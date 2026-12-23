package dev.ota.sdk

import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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

    private fun checker(): UpdateChecker {
        val config = OtaConfig(server.base(), "poc-2", TestSigner.publicKey)
        val fetcher = UrlConnectionFetcher()
        return UpdateChecker(config, store, UpdateDownloader(fetcher, tmp.root), fetcher, BouncyCastleEd25519)
    }

    private fun payload(
        id: String = "u2",
        createdAt: String = "2026-12-02T00:00:00.000Z",
        platform: String = "android",
    ) = TestSigner.manifestJson(id, createdAt, mapOf("index.android.bundle" to bundle), platform)

    private fun installed(
        id: String,
        createdAt: String,
    ) {
        val dir = File(tmp.root, "updates/$id").apply { mkdirs() }
        File(dir, "index.android.bundle").writeText("x")
        File(dir, "manifest.json").writeBytes(TestSigner.manifestJson(id, createdAt, mapOf("index.android.bundle" to "x".toByteArray())))
    }

    @Test fun installsNewerUpdateAndSetsCurrent() {
        server.enqueue(TestSigner.envelope("update", payload()))
        server.enqueue(bytesResponse(bundle))
        assertEquals(CheckResult.Installed("u2"), checker().checkAndInstall(runningId = null))
        assertEquals("u2", store.read().current)
        assertTrue(File(tmp.root, "updates/u2/index.android.bundle").exists())
        val req = server.takeRequest()
        assertTrue(req.path!!.startsWith("/api/manifest?platform=android&runtimeVersion=poc-2"))
    }

    @Test fun noContentIsNoUpdate() {
        server.enqueue(MockResponse().setResponseCode(204))
        assertEquals(CheckResult.NoUpdate, checker().checkAndInstall(null))
    }

    @Test fun tamperedSignatureIsRejectedAndStateUnchanged() {
        store.write(EngineState.EMPTY.copy(current = "u1", lastGood = "u1"))
        val p = payload()
        server.enqueue(TestSigner.envelope("update", p, TestSigner.sign(p + ' '.code.toByte())))
        assertTrue(checker().checkAndInstall("u1") is CheckResult.Rejected)
        assertEquals("u1", store.read().current)
        assertEquals(1, server.requestCount)
    }

    @Test fun olderCreatedAtIsIgnored() {
        installed("u1", "2026-12-05T00:00:00.000Z")
        store.write(EngineState.EMPTY.copy(current = "u1", lastGood = "u1"))
        server.enqueue(TestSigner.envelope("update", payload()))
        assertEquals(CheckResult.NoUpdate, checker().checkAndInstall("u1"))
        assertEquals(1, server.requestCount)
    }

    @Test fun createdAtNotAfterRolledBackAtIsIgnored() {
        store.write(EngineState.EMPTY.copy(rolledBackAtMillis = Manifest.parseIso("2026-12-02T00:00:00.000Z")))
        server.enqueue(TestSigner.envelope("update", payload()))
        assertEquals(CheckResult.NoUpdate, checker().checkAndInstall(null))
    }

    @Test fun badIdIsIgnored() {
        store.write(EngineState.EMPTY.copy(badIds = setOf("u2")))
        server.enqueue(TestSigner.envelope("update", payload()))
        assertEquals(CheckResult.NoUpdate, checker().checkAndInstall(null))
    }

    @Test fun wrongPlatformIsRejected() {
        server.enqueue(TestSigner.envelope("update", payload(platform = "ios")))
        assertTrue(checker().checkAndInstall(null) is CheckResult.Rejected)
        assertNull(store.read().current)
    }

    @Test fun directiveClearsCurrentAndLastGoodAndSetsRolledBackAt() {
        store.write(EngineState.EMPTY.copy(current = "u1", lastGood = "u1"))
        val d = """{"type":"rollBackToEmbedded","createdAt":"2026-12-09T00:00:00.000Z"}""".toByteArray()
        server.enqueue(TestSigner.envelope("directive", d))
        assertEquals(CheckResult.RolledBack, checker().checkAndInstall("u1"))
        val s = store.read()
        assertNull(s.current)
        assertNull(s.lastGood)
        assertEquals(Manifest.parseIso("2026-12-09T00:00:00.000Z"), s.rolledBackAtMillis)
    }

    @Test fun htmlBodyFailsAndStateUnchanged() {
        store.write(EngineState.EMPTY.copy(current = "u1", lastGood = "u1"))
        server.enqueue(MockResponse().setBody("<html>oops</html>"))
        assertTrue(checker().checkAndInstall("u1") is CheckResult.Failed)
        assertEquals("u1", store.read().current)
    }

    @Test fun hashMismatchIsRejectedNotMarkedBad() {
        server.enqueue(TestSigner.envelope("update", payload()))
        server.enqueue(bytesResponse("tampered!".toByteArray()))
        assertTrue(checker().checkAndInstall(null) is CheckResult.Rejected)
        assertFalse("u2" in store.read().badIds)
        assertFalse(File(tmp.root, "downloads/u2").exists())
    }

    @Test fun cleanupKeepsCurrentAndLastGoodOnly() {
        installed("u0", "2026-11-01T00:00:00.000Z")
        installed("u1", "2026-12-01T00:00:00.000Z")
        store.write(EngineState.EMPTY.copy(current = "u1", lastGood = "u1"))
        server.enqueue(TestSigner.envelope("update", payload()))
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
        server.enqueue(TestSigner.envelope("update", payload()))
        server.enqueue(bytesResponse(bundle))
        checker().checkAndInstall("u1")
        assertEquals(listOf("u0", "u1", "u2"), File(tmp.root, "updates").list()!!.sorted())
    }
}
