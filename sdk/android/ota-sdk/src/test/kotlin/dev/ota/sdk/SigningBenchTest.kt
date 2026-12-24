package dev.ota.sdk

import org.junit.Assert.assertTrue
import org.junit.Test

class SigningBenchTest {
    @Test
    fun reportsAPositiveMedianForBouncyCastleEd25519AndP256() {
        val out = SigningBench.run(warmup = 5, iterations = 20, sdkInt = 30)
        for (alg in listOf("ed25519-bc", "p256")) {
            val line = out.lines().single { it.startsWith("OTA_BENCH alg=$alg ") }
            val median = Regex("median_us=(\\d+)").find(line)!!.groupValues[1].toLong()
            assertTrue(line, median > 0)
        }
        assertTrue(out, out.lines().none { it.contains("alg=ed25519-platform") })
    }

    @Test
    fun everyBenchedSignatureVerifies() {
        // A bench over signatures that fail to verify would time the wrong code path.
        assertTrue(SigningBench.allVerify())
    }
}
