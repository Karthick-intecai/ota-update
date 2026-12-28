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

    private val holder1 = TestKey()
    private val holder2 = TestKey()
    private val newKey = TestKey()

    private fun checker(
        channel: String = "production",
        runtime: String = "1.0.0",
        recoveryKeys: List<ByteArray> = emptyList(),
        publicKey: ByteArray? = TestSigner.publicKey,
    ): UpdateChecker {
        val config = OtaConfig(server.base(), "app_test", channel, runtime, publicKey, recoveryKeys = recoveryKeys)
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

    private val scope = "app_test\n1.0.0"

    private fun seen(highest: Long) = EngineState.EMPTY.copy(highestSequence = highest, sequenceScope = scope)

    @Test fun releaseAtOrBelowTheHighestSequenceIsAReplay() {
        store.write(seen(5).copy(current = "u1", lastGood = "u1"))
        server.enqueue(TestSigner.envelope("release", payload(sequence = 5)))
        val r = checker().checkAndInstall("u1")
        assertTrue(r.toString(), r is CheckResult.Rejected && r.reason.startsWith("replay"))
        server.enqueue(TestSigner.envelope("release", payload(sequence = 3)))
        assertTrue(checker().checkAndInstall("u1") is CheckResult.Rejected)
        assertEquals("u1", store.read().current)
        assertEquals(2, server.requestCount)
    }

    @Test fun acceptingAReleaseRaisesTheHighestSequence() {
        server.enqueue(TestSigner.envelope("release", payload(sequence = 5)))
        server.enqueue(bytesResponse(bundle))
        assertEquals(CheckResult.Installed("u2"), checker().checkAndInstall(null))
        assertEquals(5L, store.read().highestSequence)
        assertEquals(scope, store.read().sequenceScope)
        server.enqueue(TestSigner.envelope("release", payload(id = "u3", sequence = 7)))
        server.enqueue(bytesResponse(bundle))
        assertEquals(CheckResult.Installed("u3"), checker().checkAndInstall("u2"))
        assertEquals(7L, store.read().highestSequence)
    }

    @Test fun rollbackAboveTheReleaseGoesToEmbedded() {
        store.write(seen(5).copy(current = "u2", lastGood = "u2"))
        server.enqueue(TestSigner.envelope("rollback", TestSigner.rollbackJson(sequence = 6)))
        assertEquals(CheckResult.RolledBack, checker().checkAndInstall("u2"))
        assertNull(store.read().current)
        assertEquals(6L, store.read().highestSequence)
    }

    @Test fun theSameRollbackAgainIsAQuietNoUpdate() {
        store.write(seen(6).copy(rolledBackSequence = 6))
        val before = store.read()
        server.enqueue(TestSigner.envelope("rollback", TestSigner.rollbackJson(sequence = 6)))
        assertEquals(CheckResult.NoUpdate, checker().checkAndInstall(null))
        assertEquals(before.copy(deviceId = store.read().deviceId), store.read())
    }

    @Test fun anOlderRollbackIsAReplay() {
        store.write(seen(5).copy(current = "u2", lastGood = "u2"))
        server.enqueue(TestSigner.envelope("rollback", TestSigner.rollbackJson(sequence = 4)))
        val r = checker().checkAndInstall("u2")
        assertTrue(r.toString(), r is CheckResult.Rejected && r.reason.startsWith("replay"))
        assertEquals("u2", store.read().current)
    }

    @Test fun aNewScopeResetsTheHighestSequence() {
        store.write(EngineState.EMPTY.copy(highestSequence = 50, sequenceScope = "app_other\n1.0.0"))
        server.enqueue(TestSigner.envelope("release", payload(sequence = 5)))
        server.enqueue(bytesResponse(bundle))
        assertEquals(CheckResult.Installed("u2"), checker().checkAndInstall(null))
        assertEquals(5L, store.read().highestSequence)
        assertEquals(scope, store.read().sequenceScope)
    }

    @Test fun rollbackAfterAnInterruptedDownloadCleansThePartialFiles() {
        File(tmp.root, "downloads/u2").apply { mkdirs() }.resolve("index.android.bundle").writeText("part")
        store.write(seen(5).copy(current = "u1", lastGood = "u1"))
        server.enqueue(TestSigner.envelope("rollback", TestSigner.rollbackJson(sequence = 6)))
        assertEquals(CheckResult.RolledBack, checker().checkAndInstall("u1"))
        assertFalse(File(tmp.root, "downloads/u2").exists())
    }

    @Test fun badIdIsIgnored() {
        store.write(EngineState.EMPTY.copy(badIds = setOf("u2")))
        server.enqueue(TestSigner.envelope("release", payload()))
        assertEquals(CheckResult.NoUpdate, checker().checkAndInstall(null))
    }

    @Test fun rollbackClearsCurrentAndLastGoodAndRecordsItsSequence() {
        store.write(seen(5).copy(current = "u1", lastGood = "u1"))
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

    // Recovery keys

    private val recovery get() = listOf(holder1.raw, holder2.raw)

    private fun certified(
        serial: Long,
        by: TestKey = holder2,
        key: TestKey = newKey,
        sequence: Long = 5,
        runtime: String = "1.0.0",
    ): MockResponse {
        val p = payload(sequence = sequence, runtime = runtime)
        return TestSigner.envelope("release", p, key.sign(p), keyCertificate(by, key.raw, serial))
    }

    @Test fun aCertifiedKeyVerifiesTheReleaseAndItsSerialIsStored() {
        server.enqueue(certified(serial = 2))
        server.enqueue(bytesResponse(bundle))
        assertEquals(CheckResult.Installed("u2"), checker(recoveryKeys = recovery).checkAndInstall(null))
        assertEquals(2L, store.read().keySerial)
        assertEquals("app_test", store.read().keySerialAppId)
    }

    @Test fun afterSerial2TheEmbeddedKeyIsRefused() {
        store.write(EngineState.EMPTY.copy(keySerial = 2, keySerialAppId = "app_test"))
        server.enqueue(TestSigner.envelope("release", payload()))
        val r = checker(recoveryKeys = recovery).checkAndInstall(null)
        assertTrue(r.toString(), r is CheckResult.Rejected)
        assertNull(store.read().current)
    }

    @Test fun theEmbeddedKeyWorksWhileTheStoredSerialIsAtMost1() {
        store.write(EngineState.EMPTY.copy(keySerial = 1, keySerialAppId = "app_test"))
        server.enqueue(TestSigner.envelope("release", payload()))
        server.enqueue(bytesResponse(bundle))
        assertEquals(CheckResult.Installed("u2"), checker(recoveryKeys = recovery).checkAndInstall(null))
    }

    @Test fun aSerialBelowTheStoredOneIsRefused() {
        store.write(EngineState.EMPTY.copy(keySerial = 3, keySerialAppId = "app_test"))
        server.enqueue(certified(serial = 2))
        assertTrue(checker(recoveryKeys = recovery).checkAndInstall(null) is CheckResult.Rejected)
        assertEquals(3L, store.read().keySerial)
    }

    @Test fun aCertificateByAnUnknownKeyIsRefused() {
        server.enqueue(certified(serial = 2, by = TestKey()))
        assertTrue(checker(recoveryKeys = recovery).checkAndInstall(null) is CheckResult.Rejected)
        assertEquals(0L, store.read().keySerial)
    }

    @Test fun aReleaseNotSignedByTheCertifiedKeyIsRefused() {
        val p = payload()
        server.enqueue(TestSigner.envelope("release", p, TestSigner.sign(p), keyCertificate(holder1, newKey.raw, 2)))
        assertTrue(checker(recoveryKeys = recovery).checkAndInstall(null) is CheckResult.Rejected)
        assertEquals(0L, store.read().keySerial)
    }

    @Test fun theSerialSurvivesARuntimeChange() {
        store.write(EngineState.EMPTY.copy(keySerial = 2, keySerialAppId = "app_test", sequenceScope = "app_test\n1.0.0"))
        server.enqueue(TestSigner.envelope("release", payload(runtime = "2.0.0")))
        assertTrue(checker(runtime = "2.0.0", recoveryKeys = recovery).checkAndInstall(null) is CheckResult.Rejected)
        server.enqueue(certified(serial = 2, runtime = "2.0.0"))
        server.enqueue(bytesResponse(bundle))
        assertEquals(CheckResult.Installed("u2"), checker(runtime = "2.0.0", recoveryKeys = recovery).checkAndInstall(null))
    }

    @Test fun anotherAppsSerialDoesNotCount() {
        store.write(EngineState.EMPTY.copy(keySerial = 9, keySerialAppId = "app_other"))
        server.enqueue(TestSigner.envelope("release", payload()))
        server.enqueue(bytesResponse(bundle))
        assertEquals(CheckResult.Installed("u2"), checker(recoveryKeys = recovery).checkAndInstall(null))
    }

    @Test fun noEmbeddedKeyAndNoCertificateIsRefused() {
        server.enqueue(TestSigner.envelope("release", payload()))
        val r = checker(recoveryKeys = recovery, publicKey = null).checkAndInstall(null)
        assertTrue(r is CheckResult.Rejected)
    }

    @Test fun aRollbackIsVerifiedWithTheCertifiedKey() {
        store.write(seen(5).copy(current = "u1", lastGood = "u1"))
        val p = TestSigner.rollbackJson(sequence = 6)
        server.enqueue(TestSigner.envelope("rollback", p, newKey.sign(p), keyCertificate(holder1, newKey.raw, 2)))
        assertEquals(CheckResult.RolledBack, checker(recoveryKeys = recovery, publicKey = null).checkAndInstall("u1"))
        assertEquals(2L, store.read().keySerial)
    }

    @Test fun anAppWithoutRecoveryKeysIgnoresKeyCertificate() {
        val p = payload()
        server.enqueue(TestSigner.envelope("release", p, TestSigner.sign(p), "garbage".toByteArray() to ByteArray(64)))
        server.enqueue(bytesResponse(bundle))
        assertEquals(CheckResult.Installed("u2"), checker().checkAndInstall(null))
        assertEquals(0L, store.read().keySerial)
    }
}
