package dev.ota.observability

import android.app.Activity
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
import java.util.concurrent.TimeUnit

/**
 * Starts crash reporting when the app process starts, before `Application.onCreate`. On the main
 * thread it only installs the crash handler and the activity callbacks; reading earlier exits and
 * sending run on one background thread (spec goal: under 5 ms before the first screen).
 */
class ObsInitProvider : ContentProvider() {
    override fun onCreate(): Boolean {
        val t0 = SystemClock.elapsedRealtimeNanos()
        val context = context?.applicationContext ?: return true
        runCatching { start(context) }.onFailure { Log.e(TAG, "crash reporting did not start", it) }
        Log.i(TAG, "OTA_OBS_START mainMs=${"%.2f".format((SystemClock.elapsedRealtimeNanos() - t0) / 1e6)}")
        return true
    }

    companion object {
        private const val TAG = "OTA"

        @Volatile var executor: ScheduledExecutorService? = null
            private set

        /** Builds the reporter and starts capture. Does nothing (and sends nothing) without an ingest key. */
        fun start(context: Context) {
            if (Obs.core != null) return
            val config = ObsConfig.fromManifest(context) ?: return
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

            CrashHandler.install { thread, error ->
                val event =
                    CrashHandler.crashEvent(
                        thread,
                        error,
                        runCatching { Thread.getAllStackTraces() }.getOrDefault(emptyMap()),
                        identity.resolve(pid),
                        System.currentTimeMillis(),
                        core.breadcrumbs.snapshot(),
                        device,
                    )
                Obs.capture(event)
                sessions.crashed()
            }

            val bg = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "ota-observability").apply { isDaemon = true } }
            executor = bg
            val main = Handler(Looper.getMainLooper())
            var resumed = 0
            (context as? Application)?.registerActivityLifecycleCallbacks(
                object : Application.ActivityLifecycleCallbacks {
                    override fun onActivityResumed(a: Activity) {
                        resumed++
                        Obs.breadcrumb(Breadcrumb(Time.iso(System.currentTimeMillis()), "app", "foreground"))
                        bg.execute { sessions.onResumed() }
                    }

                    override fun onActivityPaused(a: Activity) {
                        resumed = maxOf(0, resumed - 1)
                        Obs.breadcrumb(Breadcrumb(Time.iso(System.currentTimeMillis()), "app", "background"))
                        bg.execute { sessions.onPaused() }
                        bg.schedule({ sessions.checkEnd() }, 31, TimeUnit.SECONDS)
                        bg.execute { core.sender.flush() }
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

            bg.execute {
                runCatching {
                    identity.startLaunch(pid)?.let { core.breadcrumbs.add(it) }
                    sessions.recoverPrevious()
                    ExitInfoReader.sourceFor(context)?.let { source ->
                        val seenFile = File(obsDir, "exit-seen")
                        val lastSeen = runCatching { seenFile.readText().trim().toLong() }.getOrNull()
                        val (events, newest) = ExitInfoReader.read(source, lastSeen ?: 0L, identity, emptyList(), device)
                        // First launch with the SDK: exits from before it was added aren't ours to report.
                        if (lastSeen != null) events.forEach { Obs.capture(it) }
                        seenFile.writeText(newest.toString())
                    }
                }.onFailure { Log.e(TAG, "reading earlier exits failed", it) }
            }
            bg.scheduleWithFixedDelay({ runCatching { core.sender.flush() } }, 2, 30, TimeUnit.SECONDS)

            if (Build.VERSION.SDK_INT < 30) {
                val watchdog =
                    AnrWatchdog(
                        post = { main.post(it) },
                        now = SystemClock::uptimeMillis,
                        foreground = { resumed > 0 },
                        debugger = { Debug.isDebuggerConnected() },
                    ) {
                        val trace = Looper.getMainLooper().thread.stackTrace
                        Obs.capture(
                            Event(
                                eventId = UUID.randomUUID().toString(),
                                type = "anr",
                                timestamp = Time.iso(System.currentTimeMillis()),
                                level = "error",
                                identity = identity.resolve(pid),
                                exception = ExceptionInfo("ANR", "Main thread blocked for 5 s", "anr", handled = false),
                                threads = listOf(ThreadInfo("1", "main", true, CrashHandler.frames(trace))),
                                breadcrumbs = core.breadcrumbs.snapshot().takeIf { it.isNotEmpty() },
                                device = device,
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
