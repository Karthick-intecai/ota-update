package dev.ota.sdk

/**
 * Health rule (spec): an update is healthy 10 s after its **bundle starts** with no fatal error recorded.
 * The clock starts at [bundleStarted] (called from JS), not at process start, so a bundle that loads slowly
 * or never runs can't be marked healthy before it has had the chance to crash.
 */
class HealthMonitor(
    private val schedule: (delayMs: Long, task: () -> Unit) -> Unit,
    private val markHealthy: () -> Unit,
    private val afterMs: Long = 10_000L,
) {
    @Volatile private var started = false

    @Volatile private var failed = false

    @Synchronized
    fun bundleStarted() {
        if (started) return
        started = true
        schedule(afterMs) { if (!failed) markHealthy() }
    }

    fun failureRecorded() {
        failed = true
    }
}
