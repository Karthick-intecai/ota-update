package dev.ota.observability

import android.app.Activity
import android.app.ActivityManager
import android.app.Application
import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Debug
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.os.SystemClock
import android.util.Log
import java.io.File
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Starts crash reporting when the app process starts, before `Application.onCreate`. On the main
 * thread it only installs the crash handler and the activity callbacks; reading earlier exits and
 * sending run on one background thread (spec goal: under 5 ms before the first screen).
 */
class ObsInitProvider : ContentProvider() {
    override fun onCreate(): Boolean {
        val t0 = SystemClock.elapsedRealtimeNanos()
        val c0 = Debug.threadCpuTimeNanos()
        val context = context?.applicationContext ?: return true
        runCatching { start(context) }.onFailure { Log.e(TAG, "crash reporting did not start", it) }
        val wall = (SystemClock.elapsedRealtimeNanos() - t0) / 1e6
        val cpu = (Debug.threadCpuTimeNanos() - c0) / 1e6
        // mainMs: wall-clock time on the main thread; cpuMs: the main thread's own CPU time (without
        // the waits on the system that process start brings).
        Log.i(TAG, "OTA_OBS_START mainMs=${"%.2f".format(wall)} cpuMs=${"%.2f".format(cpu)}")
        return true
    }

    companion object {
        private const val TAG = "OTA"

        @Volatile var executor: ScheduledExecutorService? = null
            private set

        /** The reporter's parts, built once: on the background thread, or by a crash that comes first. */
        private class Parts(
            val core: ObsCore,
            val identity: Identity,
            val sessions: Sessions,
            val device: DeviceInfo,
            val obsDir: File,
            val pid: Int,
        )

        private fun build(
            context: Context,
            config: ObsConfig,
        ): Parts {
            val obsDir = File(context.filesDir, "ota-observability")
            val info = context.packageManager.getPackageInfo(context.packageName, 0)
            val build =
                if (Build.VERSION.SDK_INT >= 28) {
                    info.longVersionCode.toString()
                } else {
                    @Suppress("DEPRECATION")
                    info.versionCode.toString()
                }
            val base = StaticIdentity(config.appId, "android", info.versionName ?: "", build)
            val identity = Identity(obsDir, File(context.filesDir, "ota"), base)
            val queue = DiskQueue(File(obsDir, "queue"))
            val device = DeviceInfo(Build.MODEL ?: "", Build.VERSION.RELEASE ?: "", Build.SUPPORTED_ABIS.firstOrNull() ?: "")
            val pid = Process.myPid()
            val sessions =
                Sessions(obsDir, System::currentTimeMillis) { s ->
                    Obs.capture(
                        Event(
                            eventId = UUID.randomUUID().toString(),
                            type = "session",
                            timestamp = Time.iso(System.currentTimeMillis()),
                            level = "info",
                            identity = identity.resolve(pid),
                            session = s,
                        ),
                    )
                }
            val core = ObsCore(config, queue, Breadcrumbs(), identity, Sender(config, queue), device, sessions)
            Obs.install(core)
            return Parts(core, identity, sessions, device, obsDir, pid)
        }

        /** True once [start] ran in this process. */
        @Volatile private var started = false

        /**
         * Starts capture. Before the app's first screen it only installs the crash handler; the rest
         * (reading the config, building the reporter, the background thread, the activity callbacks,
         * earlier exits, sending) waits until the main thread is first idle (5 s at the latest). A crash
         * before then builds the reporter in the handler; JavaScript builds it through [Obs.ensureCore].
         * Without an ingest key nothing is recorded or sent.
         */
        fun start(context: Context) {
            if (started || Obs.core != null) return
            started = true
            val config = lazy(LazyThreadSafetyMode.SYNCHRONIZED) { ObsConfig.fromManifest(context) }
            val parts = lazy(LazyThreadSafetyMode.SYNCHRONIZED) { config.value?.let { build(context, it) } }
            Obs.ensureCore = { parts.value }

            CrashHandler.install { thread, error ->
                // React Native's native copy of a fatal JS error that the JS handler already reported.
                if (Obs.isJsFatalDuplicate(error)) return@install
                val p = parts.value ?: return@install
                val event =
                    CrashHandler.crashEvent(
                        thread,
                        error,
                        runCatching { Thread.getAllStackTraces() }.getOrDefault(emptyMap()),
                        p.identity.resolve(p.pid),
                        System.currentTimeMillis(),
                        p.core.breadcrumbs.snapshot(),
                        p.device,
                    )
                Obs.capture(event)
                p.sessions.crashed()
            }

            val main = Handler(Looper.getMainLooper())
            val once = AtomicBoolean(false)
            val rest =
                Runnable {
                    if (!once.compareAndSet(false, true)) return@Runnable
                    runCatching { if (config.value != null) afterFirstScreen(context, parts, main) }
                        .onFailure { Log.e(TAG, "crash reporting did not start", it) }
                }
            Looper.myQueue().addIdleHandler {
                rest.run()
                false
            }
            main.postDelayed(rest, 5_000)
        }

        private fun foreground(context: Context): Boolean =
            runCatching {
                val info = ActivityManager.RunningAppProcessInfo()
                ActivityManager.getMyMemoryState(info)
                info.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
            }.getOrDefault(false)

        /** On the main thread, once idle after the first screen. */
        private fun afterFirstScreen(
            context: Context,
            parts: Lazy<Parts?>,
            main: Handler,
        ) {
            val bg = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "ota-observability").apply { isDaemon = true } }
            executor = bg
            var resumed = 0
            (context as? Application)?.registerActivityLifecycleCallbacks(
                object : Application.ActivityLifecycleCallbacks {
                    override fun onActivityResumed(a: Activity) {
                        resumed++
                        Obs.breadcrumb(Breadcrumb(Time.iso(System.currentTimeMillis()), "app", "foreground"))
                        bg.execute { parts.value?.sessions?.onResumed() }
                    }

                    override fun onActivityPaused(a: Activity) {
                        resumed = maxOf(0, resumed - 1)
                        Obs.breadcrumb(Breadcrumb(Time.iso(System.currentTimeMillis()), "app", "background"))
                        bg.execute { parts.value?.sessions?.onPaused() }
                        bg.schedule({ parts.value?.sessions?.checkEnd() }, 31, TimeUnit.SECONDS)
                        bg.execute {
                            parts.value
                                ?.core
                                ?.sender
                                ?.flush()
                        }
                    }

                    override fun onActivityCreated(
                        a: Activity,
                        b: Bundle?,
                    ) = Unit

                    override fun onActivityStarted(a: Activity) = Unit

                    override fun onActivityStopped(a: Activity) = Unit

                    override fun onActivitySaveInstanceState(
                        a: Activity,
                        b: Bundle,
                    ) = Unit

                    override fun onActivityDestroyed(a: Activity) = Unit
                },
            )
            // The first activity usually resumed before these callbacks existed.
            if (foreground(context)) {
                resumed++
                bg.execute { parts.value?.sessions?.onResumed() }
            }

            bg.execute {
                runCatching {
                    val p = parts.value ?: return@runCatching
                    p.identity.startLaunch(p.pid)?.let { p.core.breadcrumbs.add(it) }
                    p.sessions.recoverPrevious()
                    ExitInfoReader.sourceFor(context)?.let { source ->
                        val seenFile = File(p.obsDir, "exit-seen")
                        val lastSeen = runCatching { seenFile.readText().trim().toLong() }.getOrNull()
                        val (events, newest) = ExitInfoReader.read(source, lastSeen ?: 0L, p.identity, emptyList(), p.device)
                        // First launch with the SDK: exits from before it was added aren't ours to report.
                        if (lastSeen != null) events.forEach { Obs.capture(it) }
                        seenFile.writeText(newest.toString())
                    }
                }.onFailure { Log.e(TAG, "reading earlier exits failed", it) }
            }
            bg.scheduleWithFixedDelay({
                runCatching {
                    parts.value
                        ?.core
                        ?.sender
                        ?.flush()
                }
            }, 2, 30, TimeUnit.SECONDS)
            // The OTA engine names this launch's update a few seconds in: refresh the launch record then
            // (every 2 s for the first minute), so a freeze or a kill reported next launch carries it.
            var refreshes = 0
            var refresher: ScheduledFuture<*>? = null
            refresher =
                bg.scheduleWithFixedDelay({
                    val p = parts.value
                    val done = p != null && runCatching { p.identity.refresh(p.pid) }.getOrDefault(false)
                    if (done || ++refreshes >= 30) refresher?.cancel(false)
                }, 1, 2, TimeUnit.SECONDS)

            if (Build.VERSION.SDK_INT < 30) {
                val watchdog =
                    AnrWatchdog(
                        post = { main.post(it) },
                        now = SystemClock::uptimeMillis,
                        foreground = { resumed > 0 },
                        debugger = { Debug.isDebuggerConnected() },
                    ) {
                        val p = parts.value ?: return@AnrWatchdog
                        val trace = Looper.getMainLooper().thread.stackTrace
                        Obs.capture(
                            Event(
                                eventId = UUID.randomUUID().toString(),
                                type = "anr",
                                timestamp = Time.iso(System.currentTimeMillis()),
                                level = "error",
                                identity = p.identity.resolve(p.pid),
                                exception = ExceptionInfo("ANR", "Main thread blocked for 5 s", "anr", handled = false),
                                threads = listOf(ThreadInfo("1", "main", true, CrashHandler.frames(trace))),
                                breadcrumbs =
                                    p.core.breadcrumbs
                                        .snapshot()
                                        .takeIf { it.isNotEmpty() },
                                device = p.device,
                            ),
                        )
                    }
                bg.scheduleWithFixedDelay({ watchdog.check() }, 1, 1, TimeUnit.SECONDS)
            }
        }
    }

    override fun query(
        uri: Uri,
        projection: Array<out String>?,
        selection: String?,
        selectionArgs: Array<out String>?,
        sortOrder: String?,
    ): Cursor? = null

    override fun getType(uri: Uri): String? = null

    override fun insert(
        uri: Uri,
        values: ContentValues?,
    ): Uri? = null

    override fun delete(
        uri: Uri,
        selection: String?,
        selectionArgs: Array<out String>?,
    ): Int = 0

    override fun update(
        uri: Uri,
        values: ContentValues?,
        selection: String?,
        selectionArgs: Array<out String>?,
    ): Int = 0
}
