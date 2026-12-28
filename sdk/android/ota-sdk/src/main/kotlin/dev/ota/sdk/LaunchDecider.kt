package dev.ota.sdk

import java.io.File

/** `bundlePath` null means the built-in bundle. `wipeUpdates` asks the caller to delete `updates/`. */
data class LaunchDecision(
    val bundlePath: String?,
    val updateId: String?,
    val newState: EngineState,
    val wipeUpdates: Boolean = false,
)

object LaunchDecider {
    /** Rollback thresholds from the spec: fixed, not tunable. */
    const val HANDLER_FAILURES_TO_ROLL_BACK = 1
    const val UNHEALTHY_STARTS_TO_ROLL_BACK = 2

    fun decide(
        state: EngineState,
        binaryId: String,
        updatesDir: File,
        previousExitBenign: Boolean = false,
        pid: Int? = null,
        readManifest: (String) -> Manifest?,
    ): LaunchDecision {
        if (state.binaryId != null && state.binaryId != binaryId) {
            // A store update wipes the updates but keeps the device id (spec §6.2: its rollout bucket stays)
            // and the highest key serial (a recovery rotation must survive it).
            val fresh =
                EngineState.EMPTY.copy(
                    binaryId = binaryId,
                    deviceId = state.deviceId,
                    keySerial = state.keySerial,
                    keySerialAppId = state.keySerialAppId,
                )
            return LaunchDecision(null, null, fresh, wipeUpdates = true)
        }
        var s = state.copy(binaryId = binaryId)

        // A previous attempt the user closed (or that exited itself) does not count as unhealthy, unless
        // the crash handler fired during it.
        val p = s.pending?.let { if (previousExitBenign && !it.handlerFailed) it.copy(startedUnhealthy = it.startedUnhealthy - 1) else it }
        s = s.copy(pending = p)
        if (p != null && p.id == s.current && (p.handlerFailed || p.startedUnhealthy >= UNHEALTHY_STARTS_TO_ROLL_BACK)) {
            s = s.copy(current = s.lastGood, badIds = s.badIds + p.id, pending = null)
        }

        fun launchable(id: String?): String? {
            if (id == null || id in s.badIds) return null
            val m = readManifest(id) ?: return null
            val f = File(File(updatesDir, id), m.launchAsset.path)
            return if (f.isFile && f.length() == m.launchAsset.size) f.absolutePath else null
        }

        var chosen: String? = null
        var path = launchable(s.current)
        if (path != null) {
            chosen = s.current
        } else {
            path = launchable(s.lastGood)
            if (path != null) chosen = s.lastGood
        }

        val pending =
            if (chosen != null && chosen != s.lastGood) {
                PendingLaunch(chosen, if (s.pending?.id == chosen) s.pending!!.startedUnhealthy + 1 else 1, false, pid)
            } else {
                null
            }
        return LaunchDecision(path, chosen, s.copy(current = chosen, pending = pending))
    }
}
