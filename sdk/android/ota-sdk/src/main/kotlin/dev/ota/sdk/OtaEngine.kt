package dev.ota.sdk

import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import java.io.File
import java.util.UUID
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

    private val health =
        HealthMonitor(
            schedule = { ms, task -> Handler(Looper.getMainLooper()).postDelayed({ task() }, ms) },
            markHealthy = { markHealthy() },
            afterMs = HEALTHY_AFTER_MS,
        )

    @Volatile private var store: StateStore? = null

    private fun otaDir(context: Context) = File(context.filesDir, "ota")

    /**
     * Chooses the bundle to launch: an absolute file path, or null for the built-in bundle.
     * Never throws: any error means the built-in bundle.
     */
    @Volatile private var once: LaunchOnce? = null

    /**
     * Runs the decision once per process, when the React host is built: later calls return the first
     * answer, so one process is one launch attempt (spec §6.6 answer 7).
     */
    @Synchronized
    fun launchBundlePath(context: Context): String? = (once ?: LaunchOnce { decideLaunch(context) }.also { once = it }).get()

    private fun decideLaunch(context: Context): String? =
        try {
            val dir = otaDir(context).apply { mkdirs() }
            FaultPoints.otaDir = dir
            val s = StateStore(dir).also { store = it }
            val decision =
                synchronized(lock) {
                    val before = s.read()
                    val benign = ExitReasons.previousExitBenign(ExitReasonSource.forContext(context), before.pending?.pid)
                    val d =
                        LaunchDecider.decide(before, binaryId(context), File(dir, "updates"), benign, android.os.Process.myPid()) {
                            readManifest(dir, it)
                        }
                    if (benign) Log.i(TAG, "OTA_EXIT_BENIGN pid=${before.pending?.pid}")
                    FaultPoints.hit(FaultPoints.DURING_LAUNCH_DECISION)
                    if (d.wipeUpdates) {
                        File(dir, "updates").deleteRecursively()
                        File(dir, "downloads").deleteRecursively()
                    }
                    // The crash SDK tags reports with this device id too: create it here if the
                    // first update check hasn't yet.
                    val newState =
                        if (d.newState.deviceId == null) d.newState.copy(deviceId = UUID.randomUUID().toString()) else d.newState
                    s.write(newState)
                    d.copy(newState = newState)
                }
            launchedId = decision.updateId
            writeLaunchIdentity(context, dir, decision.updateId, decision.newState.deviceId)
            Log.i(TAG, "OTA_LAUNCH id=${decision.updateId ?: "embedded"} pending=${decision.newState.pending}")
            decision.bundlePath
        } catch (t: Throwable) {
            Log.e(TAG, "launch decision failed; using built-in bundle", t)
            launchedId = null
            runCatching { writeLaunchIdentity(context, otaDir(context), null, store?.read()?.deviceId) }
            null
        }

    /** Records what this process launched, for `@ota/observability`. Never throws. */
    private fun writeLaunchIdentity(
        context: Context,
        dir: File,
        updateId: String?,
        deviceId: String?,
    ) {
        val config = runCatching { OtaConfig.fromContext(context) }.getOrNull()
        val ok =
            LaunchIdentity.write(
                dir,
                LaunchIdentity(android.os.Process.myPid(), updateId, config?.runtimeVersion, config?.channel, deviceId),
            )
        if (!ok) Log.w(TAG, "could not write launch identity")
    }

    /** The JS bundle has started running: starts the 10 s health clock. Called by the React Native bridge. */
    fun bundleStarted() = health.bundleStarted()

    /**
     * Starts the background update check and the native crash handler. Call once, after [launchBundlePath].
     * It makes the launch decision if it hasn't run, which counts a launch attempt of a pending update:
     * call it only where React Native starts (inside the `reactHost` lazy), never in `Application.onCreate`,
     * or a process started for a push or background job counts as a failed launch.
     */
    fun start(context: Context) {
        val app = context.applicationContext
        // The check reports which update is running: make sure the (once-only) decision has happened.
        launchBundlePath(app)
        installCrashHandler()
        executor.execute {
            try {
                Log.i(TAG, "OTA_CHECK result=${runCheck(app, armFault = true)}")
            } catch (t: Throwable) {
                Log.e(TAG, "update check crashed", t)
            }
        }
    }

    /** Runs an update check now, on the caller's thread, and returns the result's name (e.g. "NoUpdate"). */
    fun checkNow(context: Context): String = runCheck(context.applicationContext, armFault = false)::class.simpleName ?: "Unknown"

    private fun runCheck(
        app: Context,
        armFault: Boolean,
    ): CheckResult {
        val config = OtaConfig.fromContext(app)
        val s = store ?: StateStore(otaDir(app))
        val fetcher = UrlConnectionFetcher()
        if (armFault && FaultPoints.isCompiledIn) {
            runCatching {
                fetcher.get("${config.serverUrl}/api/poc/fault").use { r ->
                    FaultPoints.arm(org.json.JSONObject(r.body.readBytes().toString(Charsets.UTF_8)).optString("point", ""))
                }
            }
        }
        val checker =
            UpdateChecker(config, s, UpdateDownloader(fetcher, otaDir(app)), fetcher, Ed25519s.forSdk(Build.VERSION.SDK_INT), lock)
        return checker.checkAndInstall(launchedId)
    }

    @Volatile private var crashHandlerInstalled = false

    /** Records a launch failure on any uncaught native exception, then hands it to the previous handler. */
    private fun installCrashHandler() {
        if (crashHandlerInstalled) return
        crashHandlerInstalled = true
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, error ->
            runCatching { recordLaunchFailure() }
            previous?.uncaughtException(thread, error)
        }
    }

    /** The running update reached a healthy state: it becomes last-known-good. */
    fun markHealthy() {
        val id = launchedId ?: return
        FaultPoints.hit(FaultPoints.BEFORE_HEALTHY)
        runCatching {
            synchronized(lock) {
                val s = store ?: return
                val state = s.read()
                HealthTransition.healthy(state, id)?.let {
                    s.write(it)
                    Log.i(TAG, "OTA_HEALTHY id=$id")
                }
            }
        }.onFailure { Log.e(TAG, "markHealthy failed", it) }
    }

    /** Called synchronously from crash handlers before the process dies. */
    fun recordLaunchFailure() {
        health.failureRecorded()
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
