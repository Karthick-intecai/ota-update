package dev.ota.observability

import java.util.UUID

/**
 * Catches uncaught JVM exceptions: records them, then always hands them to the previous handler
 * (the OTA engine's, then the system's), exactly once, even when recording fails.
 */
class CrashHandler(
    private val previous: Thread.UncaughtExceptionHandler?,
    private val record: (Thread, Throwable) -> Unit,
) : Thread.UncaughtExceptionHandler {
    override fun uncaughtException(
        thread: Thread,
        error: Throwable,
    ) {
        try {
            record(thread, error)
        } catch (_: Throwable) {
            // Recording must never stop the crash from reaching the previous handler.
        } finally {
            previous?.uncaughtException(thread, error)
        }
    }

    companion object {
        fun install(record: (Thread, Throwable) -> Unit) {
            val previous = Thread.getDefaultUncaughtExceptionHandler()
            if (previous is CrashHandler) return
            Thread.setDefaultUncaughtExceptionHandler(CrashHandler(previous, record))
        }

        fun frames(trace: Array<StackTraceElement>): List<Frame> =
            trace.map {
                Frame(
                    function = "${it.className}.${it.methodName}",
                    file = it.fileName,
                    line = it.lineNumber.takeIf { n -> n >= 0 },
                )
            }

        /** A `crash` event: the crashing thread with the exception's own trace, then every other thread. */
        fun crashEvent(
            thread: Thread,
            error: Throwable,
            allThreads: Map<Thread, Array<StackTraceElement>>,
            identity: EventIdentity,
            nowMs: Long,
            breadcrumbs: List<Breadcrumb>,
            device: DeviceInfo?,
        ): Event {
            val root = generateSequence(error) { it.cause }.last()
            val threads =
                listOf(ThreadInfo(thread.id.toString(), thread.name, true, frames(error.stackTrace))) +
                    allThreads.filterKeys { it != thread }.map { (t, trace) -> ThreadInfo(t.id.toString(), t.name, false, frames(trace)) }
            return Event(
                eventId = UUID.randomUUID().toString(),
                type = "crash",
                timestamp = Time.iso(nowMs),
                level = "fatal",
                identity = identity,
                exception = ExceptionInfo(error.javaClass.name, error.message ?: "", "jvm", handled = false),
                threads = threads,
                breadcrumbs = breadcrumbs.takeIf { it.isNotEmpty() },
                contexts =
                    if (root !==
                        error
                    ) {
                        org.json.JSONObject().put(
                            "cause",
                            org.json.JSONObject().put("type", root.javaClass.name).put(
                                "value",
                                root.message ?: "",
                            ),
                        )
                    } else {
                        null
                    },
                device = device,
            )
        }
    }
}
