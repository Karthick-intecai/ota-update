package dev.ota.sdk

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

class P256Test {
    private val vectors = Vectors.json("p256.json")
    private val publicKey = Vectors.b64(vectors.getString("publicKeyB64"))

    @Test
    fun everyVectorGivesItsExpectedResult() {
        val cases = vectors.getJSONArray("cases")
        for (i in 0 until cases.length()) {
            val c = cases.getJSONObject(i)
            val ok = P256Verifier.verify(publicKey, Vectors.b64(c.getString("messageB64")), Vectors.b64(c.getString("signatureB64")))
            assertEquals(c.getString("name"), c.getBoolean("valid"), ok)
        }
    }

    @Test
    fun wrongSizedKeyOrSignatureIsFalseNotAnError() {
        val c = vectors.getJSONArray("cases").getJSONObject(0)
        val msg = Vectors.b64(c.getString("messageB64"))
        val sig = Vectors.b64(c.getString("signatureB64"))
        assertFalse(P256Verifier.verify(publicKey.copyOf(64), msg, sig))
        assertFalse(P256Verifier.verify(publicKey, msg, sig.copyOf(63)))
    }
}
