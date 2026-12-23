package dev.ota.sdk

import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import java.io.File
import java.util.concurrent.Executors

/**
 * The engine's entry points for the host app and the React Native bridge.
 * Launch decision rules: docs/superpowers/specs/2026-12-23-poc-2-rn-update-engine-design.md.
 */
object OtaEngine {
    private const val TAG = "OTA"
    const val HEALTHY_AFTER_MS = 10_000L

    private val lock = Any()
    private val executor = Executors.newSingleThreadExecutor { r -> Thread(r, "ota-engine").apply { isDaemon = true } }

    @Volatile private var launchedId: String? = null

    @Volatile private var failureRecorded = false

    @Volatile private var store: StateStore? = null

    private fun otaDir(context: Context) = File(context.filesDir, "ota")

    /**
     * Chooses the bundle to launch: an absolute file path, or null for the built-in bundle.
     * Never throws: any error means the built-in bundle.
     */
    fun launchBundlePath(context: Context): String? =
        try {
            val dir = otaDir(context).apply { mkdirs() }
            FaultPoints.otaDir = dir
            val s = StateStore(dir).also { store = it }
            val decision =
                synchronized(lock) {
                    val d = LaunchDecider.decide(s.read(), binaryId(context), File(dir, "updates")) { readManifest(dir, it) }
                    FaultPoints.hit(FaultPoints.DURING_LAUNCH_DECISION)
                    if (d.wipeUpdates) {
                        File(dir, "updates").deleteRecursively()
                        File(dir, "downloads").deleteRecursively()
                    }
                    s.write(d.newState)
                    d
                }
            launchedId = decision.updateId
            Log.i(TAG, "OTA_LAUNCH id=${decision.updateId ?: "embedded"} pending=${decision.newState.pending}")
            decision.bundlePath
        } catch (t: Throwable) {
            Log.e(TAG, "launch decision failed; using built-in bundle", t)
            launchedId = null
            null
        }

    /** Starts the background update check and the health timer. Call once, after [launchBundlePath]. */
    fun start(context: Context) {
        val app = context.applicationContext
        executor.execute {
            try {
                val config = OtaConfig.fromContext(app)
                val s = store ?: StateStore(otaDir(app))
                val fetcher = UrlConnectionFetcher()
                if (FaultPoints.isCompiledIn) {
                    runCatching {
                        fetcher.get("${config.serverUrl}/api/poc/fault").use { r ->
                            FaultPoints.arm(org.json.JSONObject(r.body.readBytes().toString(Charsets.UTF_8)).optString("point", ""))
                        }
                    }
                }
                val checker =
                    UpdateChecker(config, s, UpdateDownloader(fetcher, otaDir(app)), fetcher, Ed25519s.forSdk(Build.VERSION.SDK_INT), lock)
                Log.i(TAG, "OTA_CHECK result=${checker.checkAndInstall(launchedId)}")
            } catch (t: Throwable) {
                Log.e(TAG, "update check crashed", t)
            }
        }
        Handler(Looper.getMainLooper()).postDelayed({ if (!failureRecorded) markHealthy() }, HEALTHY_AFTER_MS)
    }

    /** The running update reached a healthy state: it becomes last-known-good. */
    fun markHealthy() {
        val id = launchedId ?: return
        FaultPoints.hit(FaultPoints.BEFORE_HEALTHY)
        runCatching {
            synchronized(lock) {
                val s = store ?: return
                val state = s.read()
                if (state.current == id && (state.lastGood != id || state.pending != null)) {
                    s.write(state.copy(lastGood = id, pending = null))
                    Log.i(TAG, "OTA_HEALTHY id=$id")
                }
            }
        }.onFailure { Log.e(TAG, "markHealthy failed", it) }
    }

    /** Called synchronously from crash handlers before the process dies. */
    fun recordLaunchFailure() {
        failureRecorded = true
        val id = launchedId ?: return
        runCatching {
            synchronized(lock) {
                val s = store ?: return
                val state = s.read()
                val p = state.pending
                if (p != null && p.id == id && !p.handlerFailed) {
                    s.write(state.copy(pending = p.copy(handlerFailed = true)))
                    Log.w(TAG, "OTA_LAUNCH_FAILED id=$id")
                }
            }
        }
    }

    /** The update this process launched (null = built-in) and whether it is the built-in bundle. */
    fun currentUpdate(): Pair<String?, Boolean> = launchedId to (launchedId == null)

    /** Writes a line the POC harness reads (logcat tag OTA). */
    fun log(message: String) = Log.i(TAG, message)

    private fun readManifest(
        dir: File,
        id: String,
    ): Manifest? = runCatching { Manifest.parse(File(dir, "updates/$id/manifest.json").readText()) }.getOrNull()

    private fun binaryId(context: Context): String {
        val info = context.packageManager.getPackageInfo(context.packageName, 0)
        val code =
            if (Build.VERSION.SDK_INT >= 28) {
                info.longVersionCode
            } else {
                @Suppress("DEPRECATION")
                info.versionCode.toLong()
            }
        return "$code|${info.versionName}"
    }
}
