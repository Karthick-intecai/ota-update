package dev.ota.sdk

import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.URLEncoder
import java.util.UUID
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

    /** The per-install id, created and saved on first use. */
    private fun deviceId(): String =
        synchronized(lock) {
            val s = store.read()
            s.deviceId ?: UUID.randomUUID().toString().also { store.write(s.copy(deviceId = it)) }
        }

    private fun check(runningId: String?): CheckResult {
        val url =
            "${config.serverUrl}/v1/native/${enc(config.appId)}/manifest?platform=${config.platform}" +
                "&runtimeVersion=${enc(config.runtimeVersion)}&channel=${enc(config.channel)}&deviceId=${enc(deviceId())}" +
                (runningId?.let { "&currentUpdateId=${enc(it)}" } ?: "")
        val env =
            fetcher.get(url).use { r ->
                if (r.code == 204) return CheckResult.NoUpdate
                if (r.code != 200) return CheckResult.Failed("HTTP ${r.code}")
                JSONObject(r.body.readBytes().toString(Charsets.UTF_8))
            }
        val kind = env.getString("kind")
        val payload = decodeB64(env.getString("payload"))
        val signature = decodeB64(env.getString("signature"))
        if (kind != "release" && kind != "rollback") return CheckResult.Rejected("unknown kind $kind")
        val verified =
            try {
                val (key, serial) = signingKey(env.optJSONObject("keyCertificate"))
                ManifestVerifier.verify(payload, signature, key, config.platform, config.runtimeVersion, ed25519).also {
                    if (serial != null) rememberSerial(serial)
                }
            } catch (e: VerificationException) {
                return CheckResult.Rejected(e.message ?: "verification failed")
            }
        return when (verified) {
            is Verified.RollBackToEmbedded ->
                if (kind == "rollback") applyRollback(verified.sequence) else CheckResult.Rejected("release reply is a rollback")
            is Verified.Update ->
                if (kind ==
                    "release"
                ) {
                    install(verified.manifest, payload, runningId)
                } else {
                    CheckResult.Rejected("rollback reply is a release")
                }
        }
    }

    /** The highest key serial accepted for this app (0: none yet). */
    private fun keySerial(s: EngineState): Long = if (s.keySerialAppId == config.appId) s.keySerial else 0

    /**
     * The key to verify a reply with, and the serial to remember once it verifies (null without
     * recovery keys). A key certificate counts only when the app has recovery keys; the embedded key
     * counts as serial 1, so it is refused once a higher serial has been accepted.
     */
    private fun signingKey(certificate: JSONObject?): Pair<ByteArray, Long?> {
        if (config.recoveryKeys.isEmpty()) {
            return (config.publicKey ?: throw VerificationException("no signing key")) to null
        }
        val stored = keySerial(store.read())
        if (certificate != null) {
            val cert =
                KeyCertificates.verify(
                    decodeB64(certificate.getString("payload")),
                    decodeB64(certificate.getString("signature")),
                    config.recoveryKeys,
                    config.appId,
                    stored,
                    ed25519,
                )
            return cert.publicKey to cert.serial
        }
        val embedded = config.publicKey ?: throw VerificationException("no key certificate and no embedded key")
        if (stored > 1) throw VerificationException("embedded key refused: key serial $stored was accepted")
        return embedded to 1L
    }

    private fun rememberSerial(serial: Long) =
        synchronized(lock) {
            val s = store.read()
            if (serial > keySerial(s)) store.write(s.copy(keySerial = serial, keySerialAppId = config.appId))
        }

    private val scope get() = "${config.appId}\n${config.runtimeVersion}"

    /** The highest accepted sequence and last applied rollback, reset when the app or runtime changes. */
    private fun seen(s: EngineState): Pair<Long, Long?> =
        if (s.sequenceScope == scope) s.highestSequence to s.rolledBackSequence else 0L to null

    private fun applyRollback(sequence: Long): CheckResult =
        synchronized(lock) {
            val s = store.read()
            val (highest, rolledBack) = seen(s)
            if (sequence == rolledBack) return CheckResult.NoUpdate
            if (sequence <= highest) return CheckResult.Rejected("replay: rollback $sequence <= $highest")
            store.write(
                s.copy(
                    current = null,
                    lastGood = null,
                    pending = null,
                    rolledBackSequence = sequence,
                    highestSequence = sequence,
                    sequenceScope = scope,
                ),
            )
            File(store.otaDir, "downloads").listFiles()?.forEach { it.deleteRecursively() }
            CheckResult.RolledBack
        }

    private fun install(
        m: Manifest,
        payload: ByteArray,
        runningId: String?,
    ): CheckResult {
        val s = store.read()
        if (m.id in s.badIds || m.id == s.current) return CheckResult.NoUpdate
        val (highest, _) = seen(s)
        if (m.sequence <= highest) return CheckResult.Rejected("replay: release ${m.sequence} <= $highest")
        try {
            downloader.download(m, payload) { f -> f.url }
        } catch (e: HashMismatchException) {
            File(store.otaDir, "downloads/${m.id}").deleteRecursively()
            return CheckResult.Rejected(e.message ?: "hash mismatch")
        }
        FaultPoints.hit(FaultPoints.AFTER_RENAME_BEFORE_STATE)
        synchronized(lock) {
            val now = store.read()
            store.write(now.copy(current = m.id, highestSequence = m.sequence, sequenceScope = scope))
            FaultPoints.hit(FaultPoints.AFTER_STATE_WRITE)
            // Never delete the folder this process is running from (it may still be pending, not lastGood).
            cleanup(setOfNotNull(m.id, now.lastGood, runningId))
        }
        return CheckResult.Installed(m.id)
    }

    // java.util.Base64 needs API 26; minSdk is 24, so use Kotlin's pure implementation.
    @OptIn(ExperimentalEncodingApi::class)
    private fun decodeB64(s: String): ByteArray = Base64.Default.decode(s)

    private fun cleanup(keep: Set<String>) {
        File(store.otaDir, "updates").listFiles()?.filter { it.name !in keep }?.forEach { it.deleteRecursively() }
        File(store.otaDir, "downloads").listFiles()?.forEach { it.deleteRecursively() }
    }
}
