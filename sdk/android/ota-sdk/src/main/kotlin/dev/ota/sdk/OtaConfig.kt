package dev.ota.sdk

import android.content.Context
import android.content.pm.PackageManager
import kotlin.io.encoding.Base64
import kotlin.io.encoding.ExperimentalEncodingApi

data class OtaConfig(
    val serverUrl: String,
    /** The app's public id (`app_…`). */
    val appId: String,
    /** `<environment>` or `<environment>/<channel>`. */
    val channel: String = "production",
    val runtimeVersion: String,
    /** The signing key built into the app (counts as key serial 1); optional when [recoveryKeys] are set. */
    val publicKey: ByteArray?,
    val platform: String = "android",
    /** The organization's recovery keys (raw Ed25519, 1 to 4): they vouch for signing keys by key certificate. */
    val recoveryKeys: List<ByteArray> = emptyList(),
) {
    init {
        require(publicKey != null || recoveryKeys.isNotEmpty()) { "dev.ota.publicKey or dev.ota.recoveryKeys is needed" }
    }

    companion object {
        /**
         * Reads `dev.ota.serverUrl`, `dev.ota.appId`, `dev.ota.channel` (optional, default production),
         * `dev.ota.runtimeVersion`, `dev.ota.publicKey` (base64, 32 raw bytes) and `dev.ota.recoveryKeys`
         * (up to 4 such keys, comma-separated) meta-data.
         */
        fun fromContext(context: Context): OtaConfig {
            @Suppress("DEPRECATION")
            val meta =
                context.packageManager.getApplicationInfo(context.packageName, PackageManager.GET_META_DATA).metaData
                    ?: error("no OTA meta-data")
            return fromValues { meta.getString(it) }
        }

        /** Parses the meta-data values that [get] returns by name. */
        fun fromValues(get: (String) -> String?): OtaConfig {
            val recoveryKeys =
                get("dev.ota.recoveryKeys")
                    ?.split(',')
                    ?.map { it.trim() }
                    ?.filter { it.isNotEmpty() }
                    ?.map { key(it, "dev.ota.recoveryKeys") }
                    .orEmpty()
            // 2 per set; a build made after a set replacement trusts the old and new sets (4).
            require(recoveryKeys.size <= 4) { "dev.ota.recoveryKeys holds at most 4 keys" }
            val publicKey = get("dev.ota.publicKey")?.takeIf { it.isNotBlank() }?.let { key(it, "dev.ota.publicKey") }
            if (publicKey == null && recoveryKeys.isEmpty()) error("dev.ota.publicKey missing")
            return OtaConfig(
                serverUrl = (get("dev.ota.serverUrl") ?: error("dev.ota.serverUrl missing")).trimEnd('/'),
                appId = get("dev.ota.appId") ?: error("dev.ota.appId missing"),
                channel = get("dev.ota.channel")?.takeIf { it.isNotBlank() } ?: "production",
                runtimeVersion = get("dev.ota.runtimeVersion") ?: error("dev.ota.runtimeVersion missing"),
                publicKey = publicKey,
                recoveryKeys = recoveryKeys,
            )
        }

        // android.util.Base64 is a stub in unit tests; Kotlin's works everywhere.
        @OptIn(ExperimentalEncodingApi::class)
        private fun key(
            b64: String,
            name: String,
        ): ByteArray {
            val bytes =
                try {
                    Base64.Default.decode(b64.trim())
                } catch (e: IllegalArgumentException) {
                    throw IllegalArgumentException("$name is not base64", e)
                }
            require(bytes.size == 32) { "$name keys must be 32 bytes" }
            return bytes
        }
    }

    override fun equals(other: Any?): Boolean =
        other is OtaConfig &&
            serverUrl == other.serverUrl &&
            appId == other.appId &&
            channel == other.channel &&
            runtimeVersion == other.runtimeVersion &&
            (publicKey?.contentEquals(other.publicKey ?: ByteArray(0)) ?: (other.publicKey == null)) &&
            platform == other.platform &&
            recoveryKeys.size == other.recoveryKeys.size &&
            recoveryKeys.zip(other.recoveryKeys).all { (a, b) -> a.contentEquals(b) }

    override fun hashCode(): Int = serverUrl.hashCode() * 31 + runtimeVersion.hashCode()
}
