package dev.ota.sdk

import java.io.ByteArrayOutputStream
import java.security.KeyFactory
import java.security.Signature
import java.security.spec.X509EncodedKeySpec

/**
 * P-256 ECDSA (SHA-256) verification with the platform's JCA, on every Android version.
 * Wire format: public key = 65-byte uncompressed point (04||x||y), signature = 64-byte r||s. Never throws.
 */
object P256Verifier {
    /** SubjectPublicKeyInfo header for an uncompressed P-256 point (id-ecPublicKey, prime256v1). */
    private val SPKI_PREFIX = hex("3059301306072a8648ce3d020106082a8648ce3d030107034200")

    fun verify(
        publicKey: ByteArray,
        message: ByteArray,
        signature: ByteArray,
    ): Boolean =
        runCatching {
            if (publicKey.size != 65 || publicKey[0] != 0x04.toByte() || signature.size != 64) return false
            val key = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(SPKI_PREFIX + publicKey))
            Signature.getInstance("SHA256withECDSA").run {
                initVerify(key)
                update(message)
                verify(der(signature))
            }
        }.getOrDefault(false)

    /** r||s -> DER SEQUENCE { INTEGER r, INTEGER s }. */
    private fun der(rs: ByteArray): ByteArray {
        fun integer(b: ByteArray): ByteArray {
            var v = b.dropWhile { it == 0.toByte() }.toByteArray()
            if (v.isEmpty()) v = byteArrayOf(0)
            if (v[0].toInt() and 0x80 != 0) v = byteArrayOf(0) + v
            return byteArrayOf(0x02, v.size.toByte()) + v
        }
        val body =
            ByteArrayOutputStream()
                .apply {
                    write(integer(rs.copyOfRange(0, 32)))
                    write(integer(rs.copyOfRange(32, 64)))
                }.toByteArray()
        return byteArrayOf(0x30, body.size.toByte()) + body
    }

    private fun hex(s: String) = ByteArray(s.length / 2) { s.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
}
