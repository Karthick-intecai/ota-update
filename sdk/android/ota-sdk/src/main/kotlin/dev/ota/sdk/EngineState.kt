package dev.ota.sdk

/** The update currently on trial: launches started without reaching healthy, and whether a crash handler fired. */
data class PendingLaunch(
    val id: String,
    val startedUnhealthy: Int,
    val handlerFailed: Boolean,
)

data class EngineState(
    val current: String?,
    val lastGood: String?,
    val pending: PendingLaunch?,
    val badIds: Set<String>,
    val rolledBackAtMillis: Long?,
    val binaryId: String?,
) {
    companion object {
        val EMPTY = EngineState(null, null, null, emptySet(), null, null)
    }
}
