package dev.ota.sdk

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.security.MessageDigest

class HashMismatchException(
    msg: String,
) : IOException(msg)

/** Downloads an update's files into downloads/<id>/, verifies them, then renames into updates/<id>/. */
class UpdateDownloader(
    private val fetcher: HttpFetcher,
    private val otaDir: File,
) {
    /**
     * Returns updates/<id>. Resumes partial files with Range. A file that fails its SHA-256 check is
     * deleted (never resumed) and [HashMismatchException] is thrown. Any other failure throws
     * [IOException] and leaves updates/ untouched.
     */
    fun download(
        m: Manifest,
        manifestBytes: ByteArray,
        assetUrl: (ManifestFile) -> String,
    ): File {
        val dl = File(otaDir, "downloads/${m.id}").apply { mkdirs() }
        for (f in m.files) fetchFile(f, File(dl, f.path), assetUrl(f))
        FaultPoints.hit(FaultPoints.AFTER_DOWNLOAD)
        for (f in m.files) {
            val file = File(dl, f.path)
            if (sha256(file) != f.sha256) {
                file.delete()
                throw HashMismatchException("sha256 mismatch for ${f.path}")
            }
        }
        FaultPoints.hit(FaultPoints.AFTER_HASH_CHECK)
        FileOutputStream(File(dl, "manifest.json")).use {
            it.write(manifestBytes)
            it.fd.sync()
        }
        FaultPoints.hit(FaultPoints.BEFORE_RENAME)
        val dest = File(otaDir, "updates/${m.id}")
        dest.parentFile!!.mkdirs()
        if (dest.exists()) dest.deleteRecursively()
        if (!dl.renameTo(dest)) throw IOException("rename to ${dest.path} failed")
        return dest
    }

    private fun fetchFile(
        f: ManifestFile,
        target: File,
        url: String,
    ) {
        target.parentFile!!.mkdirs()
        if (target.exists() && target.length() > f.size) target.delete()
        if (target.exists() && target.length() == f.size) return // complete; the hash check decides
        val have = if (target.exists()) target.length() else 0L
        val headers = if (have > 0) mapOf("Range" to "bytes=$have-") else emptyMap()
        fetcher.get(url, headers).use { r ->
            val append =
                when (r.code) {
                    206 -> have > 0 && r.headers["content-range"]?.startsWith("bytes $have-") == true
                    200 -> false
                    else -> throw IOException("HTTP ${r.code} for ${f.path}")
                }
            if (r.code == 206 && !append) throw IOException("unexpected Content-Range for ${f.path}")
            FileOutputStream(target, append).use { out ->
                r.body.copyTo(out)
                out.fd.sync()
            }
        }
        if (target.length() != f.size) throw IOException("size ${target.length()} != ${f.size} for ${f.path}")
    }

    companion object {
        fun sha256(file: File): String {
            val md = MessageDigest.getInstance("SHA-256")
            file.inputStream().use { input ->
                val buf = ByteArray(64 * 1024)
                while (true) {
                    val n = input.read(buf)
                    if (n < 0) break
                    md.update(buf, 0, n)
                }
            }
            return md.digest().joinToString("") { "%02x".format(it) }
        }
    }
}
