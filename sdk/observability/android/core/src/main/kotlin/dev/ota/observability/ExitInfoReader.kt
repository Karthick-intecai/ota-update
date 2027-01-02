package dev.ota.observability

import android.annotation.TargetApi
import android.app.ActivityManager
import android.content.Context
import android.os.Build
import java.util.UUID

/** One past process exit, as Android reports it (a copy of the fields we use). */
data class ExitRecord(
    val pid: Int,
    val reason: Int,
    val timestamp: Long,
    val description: String?,
    val status: Int,
    val trace: String?,
) {
    companion object {
        // ApplicationExitInfo.REASON_*.
        const val REASON_CRASH = 4
        const val REASON_CRASH_NATIVE = 5
        const val REASON_ANR = 6
    }
}

fun interface ExitSource {
    fun exits(): List<ExitRecord>
}

/** Android 11+: why earlier processes of this app died. */
@TargetApi(30)
class ApplicationExitSource(
    private val context: Context,
) : ExitSource {
    override fun exits(): List<ExitRecord> {
        val am = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
        return am.getHistoricalProcessExitReasons(context.packageName, 0, 16).map { info ->
            val trace =
                if (info.reason == ExitRecord.REASON_ANR) {
                    runCatching { info.traceInputStream?.use { it.readBytes().toString(Charsets.UTF_8) } }.getOrNull()
                } else {
                    null
                }
            ExitRecord(info.pid, info.reason, info.timestamp, info.description, info.status, trace)
        }
    }
}

/**
 * Turns exits found at launch into reports: native crashes (`ndk`, no frames yet: Phase 3.2) and
 * ANRs (main thread frames from the trace), each tagged with the identity the dead process
 * recorded. Java crashes are skipped (the in-process handler reported them). Only exits newer
 * than [lastSeen] count; returns them and the newest timestamp seen.
 */
object ExitInfoReader {
    fun read(
        source: ExitSource,
        lastSeen: Long,
        identity: Identity,
        breadcrumbs: List<Breadcrumb>,
        device: DeviceInfo?,
    ): Pair<List<Event>, Long> {
        val exits = runCatching { source.exits() }.getOrDefault(emptyList()).filter { it.timestamp > lastSeen }
        val newest = exits.maxOfOrNull { it.timestamp } ?: lastSeen
        val events =
            exits.sortedBy { it.timestamp }.mapNotNull { x ->
                val id = identity.forPid(x.pid)
                when (x.reason) {
                    ExitRecord.REASON_CRASH_NATIVE ->
                        Event(
                            eventId = UUID.randomUUID().toString(),
                            type = "crash",
                            timestamp = Time.iso(x.timestamp),
                            level = "fatal",
                            identity = id,
                            exception =
                                ExceptionInfo(
                                    "NativeCrash",
                                    "${x.description ?: "native crash"} (signal ${x.status})",
                                    "ndk",
                                    handled = false,
                                ),
                            device = device,
                        )
                    ExitRecord.REASON_ANR ->
                        Event(
                            eventId = UUID.randomUUID().toString(),
                            type = "anr",
                            timestamp = Time.iso(x.timestamp),
                            level = "error",
                            identity = id,
                            exception = ExceptionInfo("ANR", x.description ?: "Application Not Responding", "anr", handled = false),
                            threads = x.trace?.let { listOf(ThreadInfo("1", "main", true, AnrTraceParser.parse(it))) },
                            device = device,
                        )
                    else -> null
                }
            }
        return events to newest
    }

    fun sourceFor(context: Context): ExitSource? = if (Build.VERSION.SDK_INT >= 30) ApplicationExitSource(context) else null
}
