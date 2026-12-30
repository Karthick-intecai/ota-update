package dev.ota.sdk

import org.json.JSONObject
import java.io.File

/**
 * What this process launched, for `@ota/observability` (contract: sdk/test-vectors/observability/README.md).
 * Written to `<otaDir>/launch-identity.json` after every launch decision; [updateId] null = built-in bundle.
 */
data class LaunchIdentity(
    val pid: Int,
    val updateId: String?,
    val runtimeVersion: String?,
    val channel: String?,
    val deviceId: String?,
) {
    companion object {
        const val FILE = "launch-identity.json"

        /** Writes atomically (temp file, then rename). Never throws; false when it couldn't write. */
        fun write(
            dir: File,
            id: LaunchIdentity,
        ): Boolean =
            runCatching {
                val json =
                    JSONObject()
                        .put("v", 1)
                        .put("pid", id.pid)
                        .put("updateId", id.updateId ?: "embedded")
                        .put("runtimeVersion", id.runtimeVersion ?: JSONObject.NULL)
                        .put("channel", id.channel ?: JSONObject.NULL)
                        .put("deviceId", id.deviceId ?: JSONObject.NULL)
                val tmp = File(dir, "$FILE.tmp")
                tmp.writeText(json.toString())
                if (!tmp.renameTo(File(dir, FILE))) {
                    tmp.delete()
                    error("rename failed")
                }
            }.isSuccess

        /** The last written identity, or null when missing or unreadable. */
        fun read(dir: File): LaunchIdentity? =
            runCatching {
                val o = JSONObject(File(dir, FILE).readText())

                fun opt(k: String) = if (o.isNull(k)) null else o.getString(k)
                LaunchIdentity(
                    pid = o.getInt("pid"),
                    updateId = o.getString("updateId").takeUnless { it == "embedded" },
                    runtimeVersion = opt("runtimeVersion"),
                    channel = opt("channel"),
                    deviceId = opt("deviceId"),
                )
            }.getOrNull()
    }
}
