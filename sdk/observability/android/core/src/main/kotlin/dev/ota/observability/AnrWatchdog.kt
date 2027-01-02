package dev.ota.observability

/**
 * Before Android 11 (no exit reasons): a ping is posted to the main thread every second; if one
 * hasn't run after 5 s while the app is in the foreground, that's one non-fatal `anr` report. Silent
 * under a debugger. [check] is called once a second from a background thread.
 */
class AnrWatchdog(
    private val post: (Runnable) -> Unit,
    private val now: () -> Long,
    private val foreground: () -> Boolean,
    private val debugger: () -> Boolean,
    private val thresholdMs: Long = 5_000,
    private val report: () -> Unit,
) {
    @Volatile private var pendingSince: Long? = null

    @Volatile private var reported = false

    fun check() {
        val since = pendingSince
        if (since == null) {
            if (!foreground()) return
            pendingSince = now()
            reported = false
            post { pendingSince = null }
            return
        }
        if (!reported && now() - since >= thresholdMs && foreground() && !debugger()) {
            reported = true
            report()
        }
    }
}
