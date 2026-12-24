package dev.ota.sdk

import kotlin.io.encoding.Base64
import kotlin.io.encoding.ExperimentalEncodingApi

/**
 * POC 3 measurement only: times signature verification of one real signed manifest per algorithm.
 * Started by the demo app only in builds made with -PotaBench=true. Keys are TEST-ONLY (sdk/test-vectors).
 */
@OptIn(ExperimentalEncodingApi::class)
object SigningBench {
    private fun b64(s: String) = Base64.decode(s)

    // manifests.json: the first "update" case, signed with the public test seed.
    private val ED_KEY = b64("vHy8tWNjdfodgkNNRmck2SN39TuYBpXdSdJtDOEiBaU=")
    private val ED_MSG =
        b64(
            "eyJpZCI6IjMzMzMzMzMzLTMzMzMtNDMzMy04MzMzLTMzMzMzMzMzMzMzMyIsImNyZWF0ZWRBdCI6IjIwMjYtMTItMDNUMDA6MDA6MDAuMDAwWiIsInJ1bnRpbWVWZXJzaW9uIjoicG9jLTIiLCJwbGF0Zm9ybSI6ImFuZHJvaWQiLCJsYXVuY2hBc3NldCI6eyJwYXRoIjoiaW5kZXguYW5kcm9pZC5idW5kbGUiLCJzaGEyNTYiOiJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiIiwic2l6ZSI6MTB9LCJhc3NldHMiOltdfQ==",
        )
    private val ED_SIG = b64("v9v7yyc+sxZXNxILgvCStCTJDXDFK3X6DzsdB80L54L/4cul2bOZHHwSQRqnrasq8GgLaWiIRXsrCibtX3y2DQ==")

    // p256.json: "real manifest payload".
    private val P256_KEY = b64("BFAzpQU/Apk6xaUJc5tiGfjSbQFrfkgO7C2BkSv7C5LEKBvSkC4SWwb0Lrbx/7WQDrlox/PNO6RjRZcpUhgOTr8=")
    private val P256_MSG =
        b64(
            "eyJpZCI6IjMzMzMzMzMzLTMzMzMtNDMzMy04MzMzLTMzMzMzMzMzMzMzMyIsImNyZWF0ZWRBdCI6IjIwMjYtMTItMDNUMDA6MDA6MDAuMDAwWiIsInJ1bnRpbWVWZXJzaW9uIjoicG9jLTIiLCJwbGF0Zm9ybSI6ImFuZHJvaWQiLCJsYXVuY2hBc3NldCI6eyJwYXRoIjoiaW5kZXguYW5kcm9pZC5idW5kbGUiLCJzaGEyNTYiOiJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiIiwic2l6ZSI6MTB9LCJhc3NldHMiOltdfQ==",
        )
    private val P256_SIG = b64("u2Q8Yj1QJV+zHMmu1h7GKs8Ef3h+OyLhVfRveiOpjlTFbI8TPNff/unTr0fZqQG+Xp5QSFRrD8dS1PXGbiiBiw==")

    private fun algorithms(sdkInt: Int): List<Pair<String, () -> Boolean>> =
        buildList {
            add("ed25519-bc" to { BouncyCastleEd25519.verify(ED_KEY, ED_MSG, ED_SIG) })
            if (sdkInt >= 33) add("ed25519-platform" to { PlatformEd25519.verify(ED_KEY, ED_MSG, ED_SIG) })
            add("p256" to { P256Verifier.verify(P256_KEY, P256_MSG, P256_SIG) })
        }

    /** True if every benched signature verifies (on the JVM, where the platform Ed25519 exists too). */
    fun allVerify(): Boolean = algorithms(33).all { it.second() }

    /** One `OTA_BENCH alg=<name> median_us=<n> p95_us=<n> ok=<bool>` line per algorithm available on [sdkInt]. */
    fun run(
        warmup: Int = 100,
        iterations: Int = 1000,
        sdkInt: Int = android.os.Build.VERSION.SDK_INT,
    ): String =
        algorithms(sdkInt).joinToString("\n") { (name, verify) ->
            var ok = true
            repeat(warmup) { ok = verify() && ok }
            val us =
                LongArray(iterations) {
                    val t = System.nanoTime()
                    ok = verify() && ok
                    (System.nanoTime() - t) / 1_000
                }.sorted()
            "OTA_BENCH alg=$name median_us=${us[us.size / 2]} p95_us=${us[(us.size * 95) / 100]} ok=$ok"
        }
}
