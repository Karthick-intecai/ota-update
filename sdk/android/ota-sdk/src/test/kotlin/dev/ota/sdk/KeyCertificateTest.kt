package dev.ota.sdk

import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.Signature
import java.util.Base64

/** An Ed25519 key pair for tests, with its raw 32-byte public key. */
class TestKey {
    private val pair: KeyPair = KeyPairGenerator.getInstance("Ed25519").generateKeyPair()
    val raw: ByteArray =
        pair.public.encoded
            .takeLast(32)
            .toByteArray()

    fun sign(bytes: ByteArray): ByteArray =
        Signature.getInstance("Ed25519").run {
            initSign(pair.private)
            update(bytes)
            sign()
        }
}

/** A key certificate in the CLI's format, signed by [by]. */
fun keyCertificate(
    by: TestKey,
    key: ByteArray,
    serial: Long,
    appId: String = "app_test",
    keyId: String = "managed",
    type: String = "otaKeyCertificate",
): Pair<ByteArray, ByteArray> {
    val payload =
        JSONObject()
            .put("type", type)
            .put("appId", appId)
            .put("keyId", keyId)
            .put("serial", serial)
            .put("publicKey", Base64.getEncoder().encodeToString(key))
            .toString()
            .toByteArray()
    return payload to by.sign(payload)
}

class KeyCertificateTest {
    private val holder1 = TestKey()
    private val holder2 = TestKey()
    private val signing = TestKey()
    private val recovery = listOf(holder1.raw, holder2.raw)

    private fun verify(
        cert: Pair<ByteArray, ByteArray>,
        minSerial: Long = 0,
        keys: List<ByteArray> = recovery,
    ) = KeyCertificates.verify(cert.first, cert.second, keys, "app_test", minSerial, BouncyCastleEd25519)

    @Test fun aCertificateByEitherRecoveryKeyIsAccepted() {
        for (h in listOf(holder1, holder2)) {
            val c = verify(keyCertificate(h, signing.raw, serial = 2))
            assertEquals("managed", c.keyId)
            assertEquals(2L, c.serial)
            assertArrayEquals(signing.raw, c.publicKey)
        }
    }

    @Test fun theCertifiedKeyVerifiesTheManifest() {
        val c = verify(keyCertificate(holder1, signing.raw, serial = 1))
        val payload = TestSigner.manifestJson("u2", "2026-12-02T00:00:00.000Z", mapOf("index.android.bundle" to "x".toByteArray()))
        val v = ManifestVerifier.verify(payload, signing.sign(payload), c.publicKey, "android", "1.0.0", BouncyCastleEd25519)
        assertTrue(v is Verified.Update)
    }

    @Test fun aSignatureByAnUnknownKeyIsRejected() {
        assertThrows(VerificationException::class.java) { verify(keyCertificate(TestKey(), signing.raw, serial = 2)) }
    }

    @Test fun anotherAppsCertificateIsRejected() {
        assertThrows(VerificationException::class.java) {
            verify(keyCertificate(holder1, signing.raw, serial = 2, appId = "app_other"))
        }
    }

    @Test fun aSerialBelowTheStoredOneIsRejectedAndEqualIsAccepted() {
        assertThrows(VerificationException::class.java) { verify(keyCertificate(holder1, signing.raw, serial = 2), minSerial = 3) }
        assertEquals(3L, verify(keyCertificate(holder1, signing.raw, serial = 3), minSerial = 3).serial)
    }

    @Test fun aWrongTypeOrABadKeyIsRejected() {
        assertThrows(VerificationException::class.java) { verify(keyCertificate(holder1, signing.raw, 2, type = "other")) }
        assertThrows(VerificationException::class.java) { verify(keyCertificate(holder1, ByteArray(31), 2)) }
        assertThrows(VerificationException::class.java) { verify(keyCertificate(holder1, signing.raw, 0)) }
        val (p, _) = keyCertificate(holder1, signing.raw, 2)
        assertThrows(VerificationException::class.java) { verify(p to holder1.sign("{".toByteArray())) }
    }

    @Test fun noRecoveryKeysRejectsEveryCertificate() {
        assertThrows(VerificationException::class.java) { verify(keyCertificate(holder1, signing.raw, 2), keys = emptyList()) }
    }
}

class OtaConfigParseTest {
    private val b64 = Base64.getEncoder()
    private val k1 = TestKey().raw
    private val k2 = TestKey().raw

    private fun parse(vararg pairs: Pair<String, String>): OtaConfig {
        val m =
            mapOf(
                "dev.ota.serverUrl" to "https://ota.example/",
                "dev.ota.appId" to "app_test",
                "dev.ota.runtimeVersion" to "1.0.0",
            ) + pairs
        return OtaConfig.fromValues { m[it] }
    }

    @Test fun oneOrTwoRecoveryKeysAreRead() {
        val one = parse("dev.ota.recoveryKeys" to b64.encodeToString(k1))
        assertEquals(1, one.recoveryKeys.size)
        val two = parse("dev.ota.recoveryKeys" to "${b64.encodeToString(k1)}, ${b64.encodeToString(k2)}")
        assertEquals(2, two.recoveryKeys.size)
        assertArrayEquals(k2, two.recoveryKeys[1])
        assertEquals(null, two.publicKey)
        assertEquals("https://ota.example", two.serverUrl)
    }

    @Test fun aBuildTrustingTheOldAndNewSetsReadsFourKeys() {
        val four = List(4) { TestKey().raw }
        val c = parse("dev.ota.recoveryKeys" to four.joinToString(",") { b64.encodeToString(it) })
        assertEquals(4, c.recoveryKeys.size)
        assertArrayEquals(four[3], c.recoveryKeys[3])
    }

    @Test fun thePublicKeyIsOptionalOnlyWithRecoveryKeys() {
        assertThrows(IllegalStateException::class.java) { parse() }
        val c = parse("dev.ota.publicKey" to b64.encodeToString(k1))
        assertArrayEquals(k1, c.publicKey)
        assertEquals(0, c.recoveryKeys.size)
    }

    @Test fun badKeysAreRefused() {
        assertThrows(IllegalArgumentException::class.java) { parse("dev.ota.recoveryKeys" to b64.encodeToString(ByteArray(31))) }
        val five = List(5) { TestKey().raw }.joinToString(",") { b64.encodeToString(it) }
        assertThrows(IllegalArgumentException::class.java) { parse("dev.ota.recoveryKeys" to five) }
        assertThrows(IllegalArgumentException::class.java) { parse("dev.ota.publicKey" to b64.encodeToString(ByteArray(5))) }
    }
}
