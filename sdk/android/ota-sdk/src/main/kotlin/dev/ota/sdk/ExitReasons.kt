package dev.ota.sdk

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build

/** Why a past process of this app ended: an `ApplicationExitInfo.REASON_*`, or null when unknown. */
fun interface ExitReasonSource {
    fun reasonFor(pid: Int): Int?

    companion object {
        /** Android 11+ exit records for this package; null on older versions or on any error. */
        fun forContext(context: Context): ExitReasonSource =
            ExitReasonSource { pid ->
                if (Build.VERSION.SDK_INT < 30) {
                    null
                } else {
                    val am = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
                    am.getHistoricalProcessExitReasons(context.packageName, 0, 16).firstOrNull { it.pid == pid }?.reason
                }
            }
    }
}

object ExitReasons {
    /** The user closed the app, or it exited itself: not a sign the update is broken (spec §6.3). */
    fun isBenign(reason: Int): Boolean =
        reason == ApplicationExitInfo.REASON_USER_REQUESTED ||
            reason == ApplicationExitInfo.REASON_USER_STOPPED ||
            reason == ApplicationExitInfo.REASON_EXIT_SELF

    /** True only when the pending attempt's process has a benign exit record. No pid or no record → false. */
    fun previousExitBenign(
        source: ExitReasonSource,
        pid: Int?,
    ): Boolean =
        pid != null &&
            try {
                source.reasonFor(pid)?.let(::isBenign) ?: false
            } catch (t: Throwable) {
                false
            }
}

/** Runs [decide] once; every later [get] returns the first answer (one launch attempt per process). */
class LaunchOnce(
    private val decide: () -> String?,
) {
    private var done = false
    private var path: String? = null

    @Synchronized
    fun get(): String? {
        if (!done) {
            path = decide()
            done = true
        }
        return path
    }
}
