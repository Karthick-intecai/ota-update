package dev.ota.sdk

import org.junit.Assert.assertEquals
import org.junit.Test

class OtaSdkTest {
    @Test
    fun versionIsZeroForPhase0() {
        assertEquals("0.0.0", OtaSdk.VERSION)
    }
}
