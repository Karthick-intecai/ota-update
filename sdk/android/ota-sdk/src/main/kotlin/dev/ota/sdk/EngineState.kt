package dev.ota.sdk

/** The update currently on trial: launches started without reaching healthy, and whether a crash handler fired. */
data class PendingLaunch(
    val id: String,
    val startedUnhealthy: Int,
    val handlerFailed: Boolean,
    /** The process that started this attempt, to look up how it ended (Android 11+). */
    val pid: Int? = null,
)

data class EngineState(
    val current: String?,
    val lastGood: String?,
    val pending: PendingLaunch?,
    val badIds: Set<String>,
    /** The signed sequence of the last rollback applied (native-v1 rollbacks carry no createdAt). */
    val rolledBackSequence: Long?,
    val binaryId: String?,
    /** A random per-install id sent with each check: the server's rollout bucket input. */
    val deviceId: String? = null,
    /** The highest signed sequence accepted (release or rollback) within [sequenceScope]. */
    val highestSequence: Long = 0,
    /** `"<appId>\n<runtimeVersion>"` the sequence numbers belong to; a change resets them. */
    val sequenceScope: String? = null,
    /** Recovery keys: the highest key serial accepted for [keySerialAppId] (kept across runtime versions). */
    val keySerial: Long = 0,
    val keySerialAppId: String? = null,
) {
    companion object {
        val EMPTY = EngineState(null, null, null, emptySet(), null, null)
    }
}
