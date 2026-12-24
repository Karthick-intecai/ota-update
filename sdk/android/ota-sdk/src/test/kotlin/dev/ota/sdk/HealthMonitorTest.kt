package dev.ota.sdk

import org.junit.Assert.assertEquals
import org.junit.Test

class HealthMonitorTest {
    private val scheduled = mutableListOf<Pair<Long, () -> Unit>>()
    private var marked = 0
    private val monitor = HealthMonitor(schedule = { ms, task -> scheduled += ms to task }, markHealthy = { marked++ })

    @Test
    fun `nothing is scheduled until the bundle starts - a bundle that never runs is never healthy`() {
        assertEquals(0, scheduled.size)
        assertEquals(0, marked)
    }

    @Test
    fun `healthy 10 s after the bundle starts when no failure was recorded`() {
        monitor.bundleStarted()
        assertEquals(listOf(10_000L), scheduled.map { it.first })
        scheduled.single().second()
        assertEquals(1, marked)
    }

    @Test
    fun `a failure recorded before the deadline prevents marking healthy`() {
        monitor.bundleStarted()
        monitor.failureRecorded()
        scheduled.single().second()
        assertEquals(0, marked)
    }

    @Test
    fun `bundleStarted twice schedules once`() {
        monitor.bundleStarted()
        monitor.bundleStarted()
        assertEquals(1, scheduled.size)
    }
}
