package dev.ota.sdk

import org.json.JSONObject

sealed interface Verified {
    data class Update(
        val manifest: Manifest,
    ) : Verified

    data class RollBackToEmbedded(
        val createdAtMillis: Long,
    ) : Verified
}

class VerificationException(
    msg: String,
    cause: Throwable? = null,
) : Exception(msg, cause)

object ManifestVerifier {
    /**
     * Verifies the Ed25519 signature over the exact payload bytes, then parses and checks the payload
     * for this app. Throws [VerificationException] on any failure.
     */
    fun verify(
        payload: ByteArray,
        signature: ByteArray,
        publicKey: ByteArray,
        platform: String,
        runtimeVersion: String,
        ed25519: Ed25519 = Ed25519s.forSdk(sdkInt()),
    ): Verified {
        if (!ed25519.verify(publicKey, payload, signature)) throw VerificationException("bad signature")
        val text = payload.toString(Charsets.UTF_8)
        val obj =
            try {
                JSONObject(text)
            } catch (e: Exception) {
                throw VerificationException("payload is not JSON", e)
            }
        if (obj.optString("type") == "rollBackToEmbedded") {
            return try {
                Verified.RollBackToEmbedded(Manifest.parseIso(obj.getString("createdAt")))
            } catch (e: Exception) {
                throw VerificationException("bad directive", e)
            }
        }
        val manifest =
            try {
                Manifest.parse(text)
            } catch (e: Exception) {
                throw VerificationException("bad manifest", e)
            }
        if (manifest.platform != platform) throw VerificationException("manifest is for ${manifest.platform}")
        if (manifest.runtimeVersion != runtimeVersion) throw VerificationException("manifest is for runtime ${manifest.runtimeVersion}")
        return Verified.Update(manifest)
    }

    /** Build.VERSION.SDK_INT on a device; 0 in JVM unit tests (android.jar stub), which selects BouncyCastle. */
    private fun sdkInt(): Int = runCatching { android.os.Build.VERSION.SDK_INT }.getOrDefault(0)
}
