package dev.ota.observability

import android.content.Context
import android.content.pm.PackageManager

/** Where and how to send reports. No ingest key: the SDK does nothing (plan Global Constraints). */
data class ObsConfig(
    val ingestKey: String,
    val appId: String,
    val serverUrl: String,
) {
    val envelopeUrl get() = "$serverUrl/i/v1/envelope"

    companion object {
        /** Reads `dev.ota.ingestKey`, `dev.ota.appId` and `dev.ota.serverUrl` from the app's manifest meta-data. */
        fun fromManifest(context: Context): ObsConfig? =
            runCatching {
                val info = context.packageManager.getApplicationInfo(context.packageName, PackageManager.GET_META_DATA)
                val meta = info.metaData ?: return null
                fromValues { meta.get(it)?.toString() }
            }.getOrNull()

        fun fromValues(get: (String) -> String?): ObsConfig? {
            val key = get("dev.ota.ingestKey")?.trim()?.takeIf { it.isNotEmpty() } ?: return null
            val appId = get("dev.ota.appId")?.trim()?.takeIf { it.isNotEmpty() } ?: return null
            val url = get("dev.ota.serverUrl")?.trim()?.trimEnd('/')?.takeIf { it.isNotEmpty() } ?: return null
            return ObsConfig(key, appId, url)
        }
    }
}
