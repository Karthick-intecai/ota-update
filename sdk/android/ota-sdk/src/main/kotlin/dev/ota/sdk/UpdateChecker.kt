package dev.ota.sdk

import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.URLEncoder
import kotlin.io.encoding.Base64
import kotlin.io.encoding.ExperimentalEncodingApi

sealed interface CheckResult {
    data object NoUpdate : CheckResult

    data class Installed(
        val id: String,
    ) : CheckResult

    data object RolledBack : CheckResult

    data class Rejected(
        val reason: String,
    ) : CheckResult

    data class Failed(
        val error: String,
    ) : CheckResult
}

/** Asks the server for the latest update and installs it. State changes happen under [lock]. */
class UpdateChecker(
    private val config: OtaConfig,
    private val store: StateStore,
    private val downloader: UpdateDownloader,
    private val fetcher: HttpFetcher,
    private val ed25519: Ed25519,
    private val lock: Any = store,
) {
    private fun enc(s: String) = URLEncoder.encode(s, "UTF-8")

    /** One check at a time per process: concurrent checks would share downloads/ and updates/<id>. */
    fun checkAndInstall(runningId: String?): CheckResult =
        synchronized(CHECK_LOCK) {
            try {
                check(runningId)
            } catch (e: IOException) {
                CheckResult.Failed(e.toString())
            } catch (e: Exception) {
                CheckResult.Failed(e.toString())
            }
        }

    private companion object {
        /** Shared by every checker: the launch check and checkForUpdate() create separate instances. */
        val CHECK_LOCK = Any()
    }

    private fun check(runningId: String?): CheckResult {
        val url =
            "${config.serverUrl}/api/manifest?platform=${config.platform}&runtimeVersion=${enc(config.runtimeVersion)}" +
                "&currentUpdateId=${enc(runningId ?: "")}"
        val (payload, signature) =
            fetcher.get(url).use { r ->
                if (r.code == 204) return CheckResult.NoUpdate
                if (r.code != 200) return CheckResult.Failed("HTTP ${r.code}")
                val env = JSONObject(r.body.readBytes().toString(Charsets.UTF_8))
                decodeB64(env.getString("payload")) to decodeB64(env.getString("signature"))
            }
        val verified =
            try {
                ManifestVerifier.verify(payload, signature, config.publicKey, config.platform, config.runtimeVersion, ed25519)
            } catch (e: VerificationException) {
                return CheckResult.Rejected(e.message ?: "verification failed")
            }
        return when (verified) {
            is Verified.RollBackToEmbedded -> applyRollback(verified.createdAtMillis)
            is Verified.Update -> install(verified.manifest, payload, runningId)
        }
    }

    private fun applyRollback(createdAt: Long): CheckResult =
        synchronized(lock) {
            val s = store.read()
            if (s.rolledBackAtMillis != null && createdAt <= s.rolledBackAtMillis) return CheckResult.NoUpdate
            store.write(s.copy(current = null, lastGood = null, pending = null, rolledBackAtMillis = createdAt))
            CheckResult.RolledBack
        }

    private fun install(
        m: Manifest,
        payload: ByteArray,
        runningId: String?,
    ): CheckResult {
        val s = store.read()
        val currentCreated = s.current?.let { readInstalledManifest(it)?.createdAtMillis }
        if (m.id in s.badIds ||
            m.id == s.current ||
            (currentCreated != null && m.createdAtMillis <= currentCreated) ||
            (s.rolledBackAtMillis != null && m.createdAtMillis <= s.rolledBackAtMillis)
        ) {
            return CheckResult.NoUpdate
        }
        try {
            downloader.download(m, payload) { f -> assetUrl(m, f) }
        } catch (e: HashMismatchException) {
            File(store.otaDir, "downloads/${m.id}").deleteRecursively()
            return CheckResult.Rejected(e.message ?: "hash mismatch")
        }
        FaultPoints.hit(FaultPoints.AFTER_RENAME_BEFORE_STATE)
        synchronized(lock) {
            val now = store.read()
            store.write(now.copy(current = m.id))
            FaultPoints.hit(FaultPoints.AFTER_STATE_WRITE)
            // Never delete the folder this process is running from (it may still be pending, not lastGood).
            cleanup(setOfNotNull(m.id, now.lastGood, runningId))
        }
        return CheckResult.Installed(m.id)
    }

    // java.util.Base64 needs API 26; minSdk is 24, so use Kotlin's pure implementation.
    @OptIn(ExperimentalEncodingApi::class)
    private fun decodeB64(s: String): ByteArray = Base64.Default.decode(s)

    private fun assetUrl(
        m: Manifest,
        f: ManifestFile,
    ) = "${config.serverUrl}/api/assets?runtimeVersion=${enc(m.runtimeVersion)}&updateId=${enc(m.id)}" +
        "&platform=${config.platform}&path=${enc(f.path)}"

    private fun readInstalledManifest(id: String): Manifest? =
        runCatching { Manifest.parse(File(store.otaDir, "updates/$id/manifest.json").readText()) }.getOrNull()

    private fun cleanup(keep: Set<String>) {
        File(store.otaDir, "updates").listFiles()?.filter { it.name !in keep }?.forEach { it.deleteRecursively() }
        File(store.otaDir, "downloads").listFiles()?.forEach { it.deleteRecursively() }
    }
}
