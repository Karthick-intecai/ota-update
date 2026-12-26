package dev.ota.sdk

import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayInputStream
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

class CheckSerializationTest {
    @get:Rule val tmp = TemporaryFolder()

    /** Answers "nothing new" slowly and records how many requests were in flight at once. */
    private class SlowFetcher(
        val active: AtomicInteger,
        val maxActive: AtomicInteger,
    ) : HttpFetcher {
        override fun get(
            url: String,
            headers: Map<String, String>,
        ): HttpFetcher.Response {
            val now = active.incrementAndGet()
            maxActive.accumulateAndGet(now, ::maxOf)
            Thread.sleep(300)
            active.decrementAndGet()
            return HttpFetcher.Response(204, emptyMap(), ByteArrayInputStream(ByteArray(0))) {}
        }
    }

    @Test
    fun twoChecksStartedTogetherNeverOverlap() {
        // The launch check and the bridge's checkForUpdate() use separate checker instances.
        val active = AtomicInteger()
        val maxActive = AtomicInteger()
        val config = OtaConfig("http://127.0.0.1:1", "app_test", runtimeVersion = "1.0.0", publicKey = TestSigner.publicKey)
        val checks =
            (1..2).map {
                thread {
                    val f = SlowFetcher(active, maxActive)
                    UpdateChecker(config, StateStore(tmp.root), UpdateDownloader(f, tmp.root), f, BouncyCastleEd25519)
                        .checkAndInstall(null)
                }
            }
        checks.forEach { it.join() }
        assertEquals(1, maxActive.get())
    }
}
