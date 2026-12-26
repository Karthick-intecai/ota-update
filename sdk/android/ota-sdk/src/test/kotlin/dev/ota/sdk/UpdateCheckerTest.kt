package dev.ota.sdk

import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class UpdateCheckerTest {
    @get:Rule val tmp = TemporaryFolder()
    private val server = MockWebServer().apply { start() }

    @After fun stop() = server.shutdown()

    private val bundle = "bundle-v2".toByteArray()
    private val store get() = StateStore(tmp.root)

    private fun checker(channel: String = "production"): UpdateChecker {
        val config = OtaConfig(server.base(), "app_test", channel, "1.0.0", TestSigner.publicKey)
        val fetcher = UrlConnectionFetcher()
        return UpdateChecker(config, store, UpdateDownloader(fetcher, tmp.root), fetcher, BouncyCastleEd25519)
    }

    private fun fileUrl(sha: String) = server.url("/files/$sha").toString()

    private fun payload(
        id: String = "u2",
        createdAt: String = "2026-12-02T00:00:00.000Z",
        platform: String = "android",
        runtime: String = "1.0.0",
        sequence: Long = 5,
    ) = TestSigner.manifestJson(id, createdAt, mapOf("index.android.bundle" to bundle), platform, runtime, sequence, ::fileUrl)

    private fun installed(
        id: String,
        createdAt: String,
    ) {
        val dir = File(tmp.root, "updates/$id").apply { mkdirs() }
        File(dir, "index.android.bundle").writeText("x")
        File(dir, "manifest.json").writeBytes(TestSigner.manifestJson(id, createdAt, mapOf("index.android.bundle" to "x".toByteArray())))
    }

    private fun query(path: String): Map<String, String> =
        path.substringAfter('?').split('&').associate {
            val (k, v) = it.split('=', limit = 2)
            k to java.net.URLDecoder.decode(v, "UTF-8")
        }

    @Test fun checkCallsTheNativeRouteWithItsQuery() {
        server.enqueue(MockResponse().setResponseCode(204))
        checker(channel = "staging/beta").checkAndInstall(runningId = null)
        val req = server.takeRequest()
        assertTrue(req.path!!, req.path!!.startsWith("/v1/native/app_test/manifest?"))
        val q = query(req.path!!)
        assertEquals("android", q["platform"])
        assertEquals("1.0.0", q["runtimeVersion"])
        assertEquals("staging/beta", q["channel"])
        assertNotNull(q["deviceId"])
        assertFalse("currentUpdateId" in q)

        server.enqueue(MockResponse().setResponseCode(204))
        checker().checkAndInstall(runningId = "u1")
        assertEquals("u1", query(server.takeRequest().path!!)["currentUpdateId"])
    }

    @Test fun deviceIdIsCreatedOnceAndReused() {
        repeat(2) { server.enqueue(MockResponse().setResponseCode(204)) }
        checker().checkAndInstall(null)
        val first = query(server.takeRequest().path!!)["deviceId"]!!
        checker().checkAndInstall(null)
        assertEquals(first, query(server.takeRequest().path!!)["deviceId"])
        assertEquals(first, store.read().deviceId)
        assertEquals(36, first.length)
    }

    @Test fun releaseInstallsFromTheSignedFileUrls() {
        server.enqueue(TestSigner.envelope("release", payload()))
        server.enqueue(bytesResponse(bundle))
        assertEquals(CheckResult.Installed("u2"), checker().checkAndInstall(runningId = null))
        assertEquals("u2", store.read().current)
        assertTrue(File(tmp.root, "updates/u2/index.android.bundle").exists())
        server.takeRequest()
        assertEquals("/files/${TestSigner.sha256(bundle)}", server.takeRequest().path)
    }

    @Test fun noContentIsNoUpdate() {
        server.enqueue(MockResponse().setResponseCode(204))
        assertEquals(CheckResult.NoUpdate, checker().checkAndInstall(null))
    }

    @Test fun http400IsFailedAndStateUnchanged() {
        store.write(EngineState.EMPTY.copy(current = "u1", lastGood = "u1"))
        server.enqueue(MockResponse().setResponseCode(400).setBody("""{"error":{"code":"bad_request"}}"""))
        assertTrue(checker().checkAndInstall("u1") is CheckResult.Failed)
        assertEquals("u1", store.read().current)
    }

    @Test fun tamperedSignatureIsRejectedAndStateUnchanged() {
        store.write(EngineState.EMPTY.copy(current = "u1", lastGood = "u1"))
        val p = payload()
        server.enqueue(TestSigner.envelope("release", p, TestSigner.sign(p + ' '.code.toByte())))
        assertTrue(checker().checkAndInstall("u1") is CheckResult.Rejected)
        assertEquals("u1", store.read().current)
        assertEquals(1, server.requestCount)
    }

    @Test fun unknownKindOrBadBase64IsNotInstalled() {
        store.write(EngineState.EMPTY.copy(current = "u1", lastGood = "u1"))
        server.enqueue(TestSigner.envelope("surprise", payload()))
        assertTrue(checker().checkAndInstall("u1") is CheckResult.Rejected)
        server.enqueue(MockResponse().setBody("""{"kind":"release","payload":"%%%","signature":"%%%","keyId":"main"}"""))
        assertTrue(checker().checkAndInstall("u1") is CheckResult.Failed)
        server.enqueue(MockResponse().setBody("""{"payload":"","signature":""}"""))
        assertTrue(checker().checkAndInstall("u1") is CheckResult.Failed)
        assertEquals("u1", store.read().current)
        assertEquals(3, server.requestCount)
    }

    @Test fun htmlBodyFailsAndStateUnchanged() {
        store.write(EngineState.EMPTY.copy(current = "u1", lastGood = "u1"))
        server.enqueue(MockResponse().setBody("<html>oops</html>"))
        assertTrue(checker().checkAndInstall("u1") is CheckResult.Failed)
        assertEquals("u1", store.read().current)
    }

    @Test fun releaseForAnotherPlatformOrRuntimeIsRejectedBeforeDownload() {
        server.enqueue(TestSigner.envelope("release", payload(platform = "ios")))
        assertTrue(checker().checkAndInstall(null) is CheckResult.Rejected)
        server.enqueue(TestSigner.envelope("release", payload(runtime = "2.0.0")))
        assertTrue(checker().checkAndInstall(null) is CheckResult.Rejected)
        assertNull(store.read().current)
        assertEquals(2, server.requestCount)
    }

    @Test fun releaseKindCarryingARollbackIsRejected() {
        server.enqueue(TestSigner.envelope("release", TestSigner.rollbackJson()))
        assertTrue(checker().checkAndInstall(null) is CheckResult.Rejected)
    }

    @Test fun olderCreatedAtIsIgnored() {
        installed("u1", "2026-12-05T00:00:00.000Z")
        store.write(EngineState.EMPTY.copy(current = "u1", lastGood = "u1"))
        server.enqueue(TestSigner.envelope("release", payload()))
        assertEquals(CheckResult.NoUpdate, checker().checkAndInstall("u1"))
        assertEquals(1, server.requestCount)
    }

    @Test fun badIdIsIgnored() {
        store.write(EngineState.EMPTY.copy(badIds = setOf("u2")))
        server.enqueue(TestSigner.envelope("release", payload()))
        assertEquals(CheckResult.NoUpdate, checker().checkAndInstall(null))
    }

    @Test fun rollbackClearsCurrentAndLastGoodAndRecordsItsSequence() {
        store.write(EngineState.EMPTY.copy(current = "u1", lastGood = "u1"))
        server.enqueue(TestSigner.envelope("rollback", TestSigner.rollbackJson(sequence = 6)))
        assertEquals(CheckResult.RolledBack, checker().checkAndInstall("u1"))
        val s = store.read()
        assertNull(s.current)
        assertNull(s.lastGood)
        assertEquals(6L, s.rolledBackSequence)
    }

    @Test fun rollbackKindCarryingAReleaseIsRejected() {
        server.enqueue(TestSigner.envelope("rollback", payload()))
        assertTrue(checker().checkAndInstall(null) is CheckResult.Rejected)
    }

    @Test fun hashMismatchIsRejectedNotMarkedBad() {
        server.enqueue(TestSigner.envelope("release", payload()))
        server.enqueue(bytesResponse("tampered!".toByteArray()))
        assertTrue(checker().checkAndInstall(null) is CheckResult.Rejected)
        assertFalse("u2" in store.read().badIds)
        assertFalse(File(tmp.root, "downloads/u2").exists())
    }

    @Test fun cleanupKeepsCurrentAndLastGoodOnly() {
        installed("u0", "2026-11-01T00:00:00.000Z")
        installed("u1", "2026-12-01T00:00:00.000Z")
        store.write(EngineState.EMPTY.copy(current = "u1", lastGood = "u1"))
        server.enqueue(TestSigner.envelope("release", payload()))
        server.enqueue(bytesResponse(bundle))
        checker().checkAndInstall("u1")
        assertEquals(listOf("u1", "u2"), File(tmp.root, "updates").list()!!.sorted())
    }

    // Torture finding 3: cleanup deleted the folder of the update the process was running (pending, not yet
    // lastGood); React Native then crashed opening its bundle.
    @Test fun cleanupNeverDeletesTheRunningUpdate() {
        installed("u0", "2026-11-01T00:00:00.000Z")
        installed("u1", "2026-12-01T00:00:00.000Z")
        store.write(EngineState.EMPTY.copy(current = "u1", lastGood = "u0", pending = PendingLaunch("u1", 1, false)))
        server.enqueue(TestSigner.envelope("release", payload()))
        server.enqueue(bytesResponse(bundle))
        checker().checkAndInstall("u1")
        assertEquals(listOf("u0", "u1", "u2"), File(tmp.root, "updates").list()!!.sorted())
    }
}
