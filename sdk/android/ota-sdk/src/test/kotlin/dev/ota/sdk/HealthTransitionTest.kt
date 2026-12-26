package dev.ota.sdk

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class HealthTransitionTest {
    private val pendingA = PendingLaunch("A", 1, false)

    @Test
    fun runningPendingUpdateBecomesLastGood() {
        val s = EngineState.EMPTY.copy(current = "A", lastGood = "Z", pending = pendingA)
        assertEquals(s.copy(lastGood = "A", pending = null), HealthTransition.healthy(s, "A"))
    }

    @Test
    fun runningUpdateStillBecomesLastGoodWhenANewerOneInstalledDuringItsTrial() {
        // A is on trial; the background check installed B (current = B). A then proves healthy.
        val s = EngineState.EMPTY.copy(current = "B", lastGood = "Z", pending = pendingA)
        assertEquals(s.copy(lastGood = "A", pending = null), HealthTransition.healthy(s, "A"))
    }

    @Test
    fun nothingChangesAfterAServerRollback() {
        // The rollback directive cleared current, lastGood and pending: A must not come back.
        val s = EngineState.EMPTY.copy(rolledBackSequence = 5L)
        assertNull(HealthTransition.healthy(s, "A"))
    }

    @Test
    fun nothingChangesWhenAlreadyLastGood() {
        val s = EngineState.EMPTY.copy(current = "A", lastGood = "A")
        assertNull(HealthTransition.healthy(s, "A"))
    }

    @Test
    fun anotherUpdatesPendingTrialIsLeftAlone() {
        val s = EngineState.EMPTY.copy(current = "B", lastGood = "Z", pending = PendingLaunch("B", 0, false))
        assertNull(HealthTransition.healthy(s, "A"))
    }
}
