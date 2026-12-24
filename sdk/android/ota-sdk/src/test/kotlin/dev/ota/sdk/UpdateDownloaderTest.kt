package dev.ota.sdk

import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException

class UpdateDownloaderTest {
    @get:Rule val tmp = TemporaryFolder()
    private val server = MockWebServer().apply { start() }

    @After fun stop() = server.shutdown()

    private val bundle = ByteArray(1000) { (it % 251).toByte() }
    private val logo = "png-bytes".toByteArray()
    private val files = linkedMapOf("index.android.bundle" to bundle, "drawable-mdpi/logo.png" to logo)
    private val payload = TestSigner.manifestJson("u1", "2026-12-01T00:00:00.000Z", files)
    private val manifest = Manifest.parse(String(payload))
    private val downloader get() = UpdateDownloader(UrlConnectionFetcher(), tmp.root)

    private fun url(f: ManifestFile) = server.url("/a/${f.path}").toString()

    @Test fun downloadsAndVerifiesAllFiles() {
        server.enqueue(bytesResponse(bundle))
        server.enqueue(bytesResponse(logo))
        val dir = downloader.download(manifest, payload) { url(it) }
        assertEquals(File(tmp.root, "updates/u1"), dir)
        assertArrayEquals(bundle, File(dir, "index.android.bundle").readBytes())
        assertArrayEquals(logo, File(dir, "drawable-mdpi/logo.png").readBytes())
        assertArrayEquals(payload, File(dir, "manifest.json").readBytes())
        assertFalse(File(tmp.root, "downloads/u1").exists())
    }

    @Test fun resumesPartialFileWithRange() {
        File(tmp.root, "downloads/u1").mkdirs()
        File(tmp.root, "downloads/u1/index.android.bundle").writeBytes(bundle.copyOfRange(0, 400))
        server.enqueue(
            bytesResponse(bundle.copyOfRange(400, 1000), 206).setHeader("Content-Range", "bytes 400-999/1000"),
        )
        server.enqueue(bytesResponse(logo))
        val dir = downloader.download(manifest, payload) { url(it) }
        assertEquals("bytes=400-", server.takeRequest().getHeader("Range"))
        assertArrayEquals(bundle, File(dir, "index.android.bundle").readBytes())
    }

    @Test fun serverIgnoringRangeRestartsAndFinalFileIsCorrect() {
        File(tmp.root, "downloads/u1").mkdirs()
        File(tmp.root, "downloads/u1/index.android.bundle").writeBytes(bundle.copyOfRange(0, 400))
        server.enqueue(bytesResponse(bundle, 200))
        server.enqueue(bytesResponse(logo))
        val dir = downloader.download(manifest, payload) { url(it) }
        assertArrayEquals(bundle, File(dir, "index.android.bundle").readBytes())
    }

    @Test fun hashMismatchDeletesTheFileAndThrows() {
        val bad = bundle.copyOf().also { it[0] = 9 }
        server.enqueue(bytesResponse(bad))
        server.enqueue(bytesResponse(logo))
        try {
            downloader.download(manifest, payload) { url(it) }
            fail("expected HashMismatchException")
        } catch (e: HashMismatchException) {
            // expected
        }
        assertFalse(File(tmp.root, "downloads/u1/index.android.bundle").exists())
        assertFalse(File(tmp.root, "updates/u1").exists())
    }

    @Test fun truncatedBodyThrowsAndNothingReachesUpdates() {
        server.enqueue(
            MockResponse().setBody(okio.Buffer().write(bundle)).setSocketPolicy(SocketPolicy.DISCONNECT_DURING_RESPONSE_BODY),
        )
        try {
            downloader.download(manifest, payload) { url(it) }
            fail("expected IOException")
        } catch (e: IOException) {
            // expected
        }
        assertFalse(File(tmp.root, "updates/u1").exists())
    }

    @Test fun failureMidDownloadLeavesExistingUpdatesUntouched() {
        val old = File(tmp.root, "updates/u0").apply { mkdirs() }
        File(old, "index.android.bundle").writeText("old")
        server.enqueue(MockResponse().setResponseCode(500))
        try {
            downloader.download(manifest, payload) { url(it) }
            fail("expected IOException")
        } catch (e: IOException) {
            // expected
        }
        assertEquals("old", File(old, "index.android.bundle").readText())
        assertTrue(File(tmp.root, "updates").list()!!.contentEquals(arrayOf("u0")))
    }
}
