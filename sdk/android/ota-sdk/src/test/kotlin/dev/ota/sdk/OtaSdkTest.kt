package dev.ota.sdk

import org.junit.Assert.assertEquals
import org.junit.Test

class OtaSdkTest {
    @Test
    fun versionIsZeroForPhase0() {
        assertEquals("0.0.0", OtaSdk.VERSION)
    }

    @Test
    fun launchBundlePathTwiceInOneProcessGivesTheSamePathAndCountsOnce() {
        var attempts = 0
        val once = LaunchOnce { "/path/${++attempts}" }
        assertEquals("/path/1", once.get())
        assertEquals("/path/1", once.get())
        assertEquals(1, attempts)
        val nullOnce =
            LaunchOnce {
                attempts++
                null
            }
        assertEquals(null, nullOnce.get())
        assertEquals(null, nullOnce.get())
        assertEquals(2, attempts)
    }
}
