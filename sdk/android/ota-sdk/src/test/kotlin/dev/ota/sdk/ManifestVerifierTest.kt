package dev.ota.sdk

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test

class ManifestVerifierTest {
    private val vectors = Vectors.json("native-v1.json")
    private val publicKey = Vectors.b64(vectors.getString("publicKeyB64"))

    @Test
    fun everyManifestVectorGivesTheExpectedResult() {
        val cases = vectors.getJSONArray("cases")
        for (i in 0 until cases.length()) {
            val c = cases.getJSONObject(i)
            val result =
                try {
                    when (
                        ManifestVerifier.verify(
                            Vectors.b64(c.getString("payloadB64")),
                            Vectors.b64(c.getString("signatureB64")),
                            publicKey,
                            c.getString("platform"),
                            c.getString("runtimeVersion"),
                        )
                    ) {
                        is Verified.Update -> "release"
                        is Verified.RollBackToEmbedded -> "rollback"
                    }
                } catch (e: VerificationException) {
                    "reject"
                }
            assertEquals(c.getString("name"), c.getString("expect"), result)
        }
    }

    @Test
    fun validManifestFieldsAreParsed() {
        val c = vectors.getJSONArray("cases").getJSONObject(0)
        val v =
            ManifestVerifier.verify(
                Vectors.b64(c.getString("payloadB64")),
                Vectors.b64(c.getString("signatureB64")),
                publicKey,
                "android",
                "1.0.0",
            ) as Verified.Update
        assertEquals("33333333-3333-4333-8333-333333333333", v.manifest.id)
        assertEquals("index.android.bundle", v.manifest.launchAsset.path)
        assertEquals(10L, v.manifest.launchAsset.size)
        assertEquals(1796256000000L, v.manifest.createdAtMillis)
        assertEquals(5L, v.manifest.sequence)
        assertEquals("https://ota.example.com/v1/assets/app_x/" + "ab".repeat(32), v.manifest.launchAsset.url)
    }

    @Test
    fun rollbackCarriesItsSequence() {
        val c = vectors.getJSONArray("cases").getJSONObject(2)
        val v =
            ManifestVerifier.verify(
                Vectors.b64(c.getString("payloadB64")),
                Vectors.b64(c.getString("signatureB64")),
                publicKey,
                "android",
                "1.0.0",
            ) as Verified.RollBackToEmbedded
        assertEquals(6L, v.sequence)
    }

    @Test
    fun rfc8032VectorsPassOnBouncyCastle() = checkRfc(BouncyCastleEd25519)

    @Test
    fun rfc8032VectorsPassOnPlatformCrypto() {
        val available = runCatching { java.security.Signature.getInstance("Ed25519") }.isSuccess
        assumeTrue("JVM lacks Ed25519", available)
        checkRfc(PlatformEd25519)
    }

    @Test
    fun forSdkPicksBouncyCastleBelow33() {
        assertTrue(Ed25519s.forSdk(32) === BouncyCastleEd25519)
        assertTrue(Ed25519s.forSdk(33) === PlatformEd25519)
    }

    private fun checkRfc(impl: Ed25519) {
        val cases = Vectors.json("ed25519-rfc8032.json").getJSONArray("cases")
        for (i in 0 until cases.length()) {
            val c = cases.getJSONObject(i)
            val pub = Vectors.hex(c.getString("publicKey"))
            val msg = Vectors.hex(c.getString("message"))
            val sig = Vectors.hex(c.getString("signature"))
            assertTrue(c.getString("name"), impl.verify(pub, msg, sig))
            sig[0] = (sig[0].toInt() xor 1).toByte()
            assertTrue("${c.getString("name")} tampered", !impl.verify(pub, msg, sig))
        }
    }
}
