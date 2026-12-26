package dev.ota.sdk

import android.content.Context
import android.content.pm.PackageManager
import android.util.Base64

data class OtaConfig(
    val serverUrl: String,
    /** The app's public id (`app_…`). */
    val appId: String,
    /** `<environment>` or `<environment>/<channel>`. */
    val channel: String = "production",
    val runtimeVersion: String,
    val publicKey: ByteArray,
    val platform: String = "android",
) {
    companion object {
        /**
         * Reads `dev.ota.serverUrl`, `dev.ota.appId`, `dev.ota.channel` (optional, default production),
         * `dev.ota.runtimeVersion` and `dev.ota.publicKey` (base64, 32 raw bytes) meta-data.
         */
        fun fromContext(context: Context): OtaConfig {
            @Suppress("DEPRECATION")
            val meta =
                context.packageManager.getApplicationInfo(context.packageName, PackageManager.GET_META_DATA).metaData
                    ?: error("no OTA meta-data")
            val key = Base64.decode(meta.getString("dev.ota.publicKey") ?: error("dev.ota.publicKey missing"), Base64.DEFAULT)
            require(key.size == 32) { "dev.ota.publicKey must be 32 bytes" }
            return OtaConfig(
                serverUrl = (meta.getString("dev.ota.serverUrl") ?: error("dev.ota.serverUrl missing")).trimEnd('/'),
                appId = meta.getString("dev.ota.appId") ?: error("dev.ota.appId missing"),
                channel = meta.getString("dev.ota.channel")?.takeIf { it.isNotBlank() } ?: "production",
                runtimeVersion = meta.getString("dev.ota.runtimeVersion") ?: error("dev.ota.runtimeVersion missing"),
                publicKey = key,
            )
        }
    }

    override fun equals(other: Any?): Boolean =
        other is OtaConfig &&
            serverUrl == other.serverUrl &&
            appId == other.appId &&
            channel == other.channel &&
            runtimeVersion == other.runtimeVersion &&
            publicKey.contentEquals(other.publicKey) &&
            platform == other.platform

    override fun hashCode(): Int = serverUrl.hashCode() * 31 + runtimeVersion.hashCode()
}
