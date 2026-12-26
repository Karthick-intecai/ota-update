package dev.ota.sdk

import android.app.ApplicationExitInfo
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ExitReasonsTest {
    @Test fun onlyUserAndSelfExitsAreBenign() {
        assertTrue(ExitReasons.isBenign(ApplicationExitInfo.REASON_USER_REQUESTED))
        assertTrue(ExitReasons.isBenign(ApplicationExitInfo.REASON_USER_STOPPED))
        assertTrue(ExitReasons.isBenign(ApplicationExitInfo.REASON_EXIT_SELF))
        for (r in listOf(
            ApplicationExitInfo.REASON_CRASH,
            ApplicationExitInfo.REASON_CRASH_NATIVE,
            ApplicationExitInfo.REASON_ANR,
            ApplicationExitInfo.REASON_SIGNALED,
            ApplicationExitInfo.REASON_LOW_MEMORY,
            ApplicationExitInfo.REASON_UNKNOWN,
        )) {
            assertFalse("reason $r", ExitReasons.isBenign(r))
        }
    }

    @Test fun previousExitBenignNeedsAPidAndABenignRecord() {
        val source = ExitReasonSource { pid -> if (pid == 111) ApplicationExitInfo.REASON_USER_REQUESTED else null }
        assertTrue(ExitReasons.previousExitBenign(source, 111))
        assertFalse(ExitReasons.previousExitBenign(source, 999))
        assertFalse(ExitReasons.previousExitBenign(source, null))
        assertFalse(ExitReasons.previousExitBenign({ ApplicationExitInfo.REASON_CRASH }, 111))
        assertFalse(ExitReasons.previousExitBenign({ throw SecurityException("no") }, 111))
        assertEquals(null, ExitReasonSource { null }.reasonFor(1))
    }
}
