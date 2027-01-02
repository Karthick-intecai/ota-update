package dev.ota.sdk

import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone

/** One file of an update, as listed in its signed manifest. `sha256` is lowercase hex. */
data class ManifestFile(
    val path: String,
    val sha256: String,
    val size: Long,
    /** Where to download it from: covered by the signature, like every other field. */
    val url: String,
)

/**
 * A verified update description. `createdAtMillis` is epoch milliseconds: minSdk 24 has no
 * java.time without desugaring.
 */
data class Manifest(
    val id: String,
    val createdAtMillis: Long,
    val runtimeVersion: String,
    val platform: String,
    /** The server's per-app commit order (native-v1); higher is newer. */
    val sequence: Long,
    val launchAsset: ManifestFile,
    val assets: List<ManifestFile>,
) {
    val files: List<ManifestFile> get() = listOf(launchAsset) + assets

    companion object {
        private val SAFE_SEGMENT = Regex("^[A-Za-z0-9._-]+$")

        /** An update id: non-empty, safe characters, never "." or "..". */
        private fun isSafe(s: String): Boolean = s != "." && s != ".." && SAFE_SEGMENT.matches(s)

        /**
         * One part of a file path. React Native's iOS asset paths hold `@` (scoped npm packages and
         * `@2x`/`@3x` images), spaces and `+`, so any character is allowed except what could leave the
         * update's folder or confuse the file system: empty, `.` and `..` parts, backslashes and control
         * characters (the server's rule, plus control characters).
         */
        private fun isSafePathPart(s: String): Boolean =
            s.isNotEmpty() && s != "." && s != ".." && s.none { it == '\\' || it.code < 0x20 || it.code == 0x7F }

        /** Parses manifest JSON. Throws on any missing or malformed field. */
        fun parse(json: String): Manifest {
            val o = JSONObject(json)

            fun file(f: JSONObject): ManifestFile {
                val path = f.getString("path")
                require(path.split('/').all(::isSafePathPart)) { "unsafe path $path" }
                val sha = f.getString("sha256").lowercase(Locale.US)
                require(sha.length == 64 && sha.all { it in '0'..'9' || it in 'a'..'f' }) { "bad sha256" }
                val size = f.getLong("size")
                require(size >= 0) { "bad size" }
                val url = f.getString("url")
                require(url.startsWith("https://") || url.startsWith("http://")) { "bad url" }
                return ManifestFile(path, sha, size, url)
            }
            val assets = o.getJSONArray("assets")
            return Manifest(
                id = o.getString("id").also { require(isSafe(it)) { "bad id" } },
                createdAtMillis = parseIso(o.getString("createdAt")),
                runtimeVersion = o.getString("runtimeVersion"),
                platform = o.getString("platform"),
                sequence = o.getLong("sequence"),
                launchAsset = file(o.getJSONObject("launchAsset")),
                assets = (0 until assets.length()).map { file(assets.getJSONObject(it)) },
            )
        }

        /** ISO-8601 UTC with milliseconds, as JavaScript's toISOString() writes it. */
        fun parseIso(s: String): Long {
            val f = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSSX", Locale.US)
            f.timeZone = TimeZone.getTimeZone("UTC")
            f.isLenient = false
            return f.parse(s)?.time ?: throw IllegalArgumentException("bad date $s")
        }
    }
}
