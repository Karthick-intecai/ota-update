package dev.ota.observability

import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class SessionsTest {
    @get:Rule val tmp = TemporaryFolder()

    private val clock = FakeClock(0)
    private val emitted = mutableListOf<SessionInfo>()

    private fun sessions() = Sessions(tmp.root, clock) { emitted += it }

    @Test fun backgroundOver30sEndsOk() {
        val s = sessions()
        s.onResumed()
        clock.now = 10_000
        s.onPaused()
        clock.now = 41_000
        s.checkEnd()
        assertEquals(listOf("ok" to 1, "ok" to 2), emitted.map { it.status to it.seq })
        assertEquals(10_000L, emitted.last().durationMs)
        s.onResumed()
        assertEquals(3, emitted.size)
        assertEquals(1, emitted.last().seq)
    }

    @Test fun backAfter20sIsTheSameSession() {
        val s = sessions()
        s.onResumed()
        s.onPaused()
        clock.now = 20_000
        s.checkEnd()
        s.onResumed()
        assertEquals(1, emitted.size)
    }

    @Test fun handledErrorMarksErrored() {
        val s = sessions()
        s.onResumed()
        s.errored()
        s.errored()
        assertEquals("errored", emitted.last().status)
        assertEquals(2, emitted.last().errors)
        assertEquals(3, emitted.last().seq)
    }

    @Test fun unfinishedSessionNextLaunchIsAbnormal() {
        sessions().onResumed()
        val next = sessions()
        next.recoverPrevious()
        assertEquals("abnormal", emitted.last().status)
        assertEquals(2, emitted.last().seq)
        next.recoverPrevious()
        assertEquals(2, emitted.size)
    }

    // ObsInitProvider queues onResumed() (app opened in the foreground) before recoverPrevious().
    @Test fun resumeBeforeRecoveryKeepsBothSessions() {
        sessions().onResumed()
        val previous = emitted.single()
        val next = sessions()
        next.onResumed()
        next.recoverPrevious()
        assertEquals(listOf("ok" to 1, "abnormal" to 2, "ok" to 1), emitted.map { it.status to it.seq })
        assertEquals(previous.sessionId, emitted[1].sessionId)
        val current = emitted[2]
        assertEquals(false, current.sessionId == previous.sessionId)
        next.onPaused()
        clock.now = 31_000
        next.checkEnd()
        assertEquals(current.sessionId to 2, emitted.last().sessionId to emitted.last().seq)
    }

    @Test fun crashedSessionIsNotAbnormalNextLaunch() {
        val s = sessions()
        s.onResumed()
        s.crashed()
        assertEquals("crashed", emitted.last().status)
        sessions().recoverPrevious()
        assertEquals("crashed", emitted.last().status)
    }
}
