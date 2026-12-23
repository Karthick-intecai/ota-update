package dev.ota.sdk

import java.io.File

/**
 * Test-build-only fault injection for the POC 2 torture test. Compiled to a no-op unless the
 * library was built with -PotaFaultInjection=true (BuildConfig.OTA_FAULT_INJECTION).
 */
object FaultPoints {
    const val AFTER_DOWNLOAD = "AFTER_DOWNLOAD"
    const val AFTER_HASH_CHECK = "AFTER_HASH_CHECK"
    const val BEFORE_RENAME = "BEFORE_RENAME"
    const val AFTER_RENAME_BEFORE_STATE = "AFTER_RENAME_BEFORE_STATE"
    const val AFTER_STATE_WRITE = "AFTER_STATE_WRITE"
    const val DURING_LAUNCH_DECISION = "DURING_LAUNCH_DECISION"
    const val BEFORE_HEALTHY = "BEFORE_HEALTHY"

    val isCompiledIn: Boolean get() = BuildConfig.OTA_FAULT_INJECTION

    @Volatile var otaDir: File? = null

    /** Stores the point armed on the server (fault builds only). */
    fun arm(point: String?) {
        if (!BuildConfig.OTA_FAULT_INJECTION) return
        val f = File(otaDir ?: return, "fault-point")
        if (point.isNullOrEmpty()) f.delete() else f.writeText(point)
    }

    fun hit(point: String) {
        if (!BuildConfig.OTA_FAULT_INJECTION) return
        val armed = runCatching { File(otaDir ?: return, "fault-point").readText().trim() }.getOrNull()
        if (armed == point) {
            android.util.Log.w("OTA", "FAULT_POINT hit=$point; killing process")
            android.os.Process.killProcess(android.os.Process.myPid())
        }
    }
}
