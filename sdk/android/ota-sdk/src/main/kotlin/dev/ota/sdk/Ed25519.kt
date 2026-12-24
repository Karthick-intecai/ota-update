package dev.ota.sdk

import org.bouncycastle.crypto.params.Ed25519PublicKeyParameters
import org.bouncycastle.crypto.signers.Ed25519Signer
import java.security.KeyFactory
import java.security.Signature
import java.security.spec.X509EncodedKeySpec

/** Ed25519 signature verification over a raw 32-byte public key. Never throws. */
interface Ed25519 {
    fun verify(
        publicKey: ByteArray,
        message: ByteArray,
        signature: ByteArray,
    ): Boolean
}

/** The platform provider: Android API 33+ (and the JDK in unit tests). */
object PlatformEd25519 : Ed25519 {
    private val SPKI_PREFIX = byteArrayOf(0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00)

    override fun verify(
        publicKey: ByteArray,
        message: ByteArray,
        signature: ByteArray,
    ): Boolean =
        runCatching {
            if (publicKey.size != 32 || signature.size != 64) return false
            val key = KeyFactory.getInstance("Ed25519").generatePublic(X509EncodedKeySpec(SPKI_PREFIX + publicKey))
            Signature.getInstance("Ed25519").run {
                initVerify(key)
                update(message)
                verify(signature)
            }
        }.getOrDefault(false)
}

/** Bundled BouncyCastle lightweight API, for Android API 24-32 where the platform has no Ed25519. */
object BouncyCastleEd25519 : Ed25519 {
    override fun verify(
        publicKey: ByteArray,
        message: ByteArray,
        signature: ByteArray,
    ): Boolean =
        runCatching {
            if (publicKey.size != 32 || signature.size != 64) return false
            Ed25519Signer().run {
                init(false, Ed25519PublicKeyParameters(publicKey, 0))
                update(message, 0, message.size)
                verifySignature(signature)
            }
        }.getOrDefault(false)
}

object Ed25519s {
    /** POC 3 measurement builds made with -PotaNoBouncyCastle=true never reach BouncyCastle (it can't verify below API 33). */
    fun forSdk(sdkInt: Int): Ed25519 = if (sdkInt >= 33 || BuildConfig.OTA_NO_BOUNCYCASTLE) PlatformEd25519 else BouncyCastleEd25519
}
