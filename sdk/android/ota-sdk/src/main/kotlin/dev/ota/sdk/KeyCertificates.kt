package dev.ota.sdk

import org.json.JSONObject
import kotlin.io.encoding.Base64
import kotlin.io.encoding.ExperimentalEncodingApi

/** A signing key vouched for by one of the organization's recovery keys. */
class KeyCertificate(
    val keyId: String,
    val serial: Long,
    val publicKey: ByteArray,
)

object KeyCertificates {
    /**
     * Checks a key certificate: signed by one of [recoveryKeys] over the exact [payload] bytes, type
     * `otaKeyCertificate`, for [appId], with a serial of at least [minSerial] (and at least 1).
     * Throws [VerificationException] on any failure.
     */
    @OptIn(ExperimentalEncodingApi::class)
    fun verify(
        payload: ByteArray,
        signature: ByteArray,
        recoveryKeys: List<ByteArray>,
        appId: String,
        minSerial: Long,
        ed25519: Ed25519,
    ): KeyCertificate {
        if (recoveryKeys.none { ed25519.verify(it, payload, signature) }) {
            throw VerificationException("key certificate is not signed by a recovery key")
        }
        val o =
            try {
                JSONObject(payload.toString(Charsets.UTF_8))
            } catch (e: Exception) {
                throw VerificationException("key certificate is not JSON", e)
            }
        val cert =
            try {
                if (o.getString("type") != "otaKeyCertificate") throw VerificationException("not a key certificate")
                if (o.getString("appId") != appId) throw VerificationException("key certificate is for another app")
                KeyCertificate(o.getString("keyId"), o.getLong("serial"), Base64.Default.decode(o.getString("publicKey")))
            } catch (e: VerificationException) {
                throw e
            } catch (e: Exception) {
                throw VerificationException("bad key certificate", e)
            }
        if (cert.publicKey.size != 32) throw VerificationException("key certificate key is not 32 bytes")
        if (cert.serial < 1) throw VerificationException("key certificate serial ${cert.serial} is below 1")
        if (cert.serial < minSerial) throw VerificationException("key certificate serial ${cert.serial} < $minSerial")
        return cert
    }
}
