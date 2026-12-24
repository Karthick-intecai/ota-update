package dev.ota.sdk

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class FaultPointsTest {
    @get:Rule val tmp = TemporaryFolder()

    @Test
    fun `an armed point fires once - consuming it removes the arm file`() {
        val dir = tmp.newFolder()
        File(dir, "fault-point").writeText("AFTER_DOWNLOAD")
        assertTrue(FaultPoints.consumeIfArmed(dir, "AFTER_DOWNLOAD"))
        assertFalse(File(dir, "fault-point").exists())
        assertFalse(FaultPoints.consumeIfArmed(dir, "AFTER_DOWNLOAD"))
    }

    @Test
    fun `a different point leaves the arm in place`() {
        val dir = tmp.newFolder()
        File(dir, "fault-point").writeText("BEFORE_HEALTHY")
        assertFalse(FaultPoints.consumeIfArmed(dir, "AFTER_DOWNLOAD"))
        assertEquals("BEFORE_HEALTHY", File(dir, "fault-point").readText())
    }

    @Test
    fun `nothing armed means nothing fires`() {
        assertFalse(FaultPoints.consumeIfArmed(tmp.newFolder(), "AFTER_DOWNLOAD"))
    }
}
