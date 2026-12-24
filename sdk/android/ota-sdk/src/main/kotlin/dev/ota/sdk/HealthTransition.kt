package dev.ota.sdk

/** State change when the update this process launched proves healthy. */
object HealthTransition {
    /** The new state, or null when nothing should change. */
    fun healthy(
        state: EngineState,
        id: String,
    ): EngineState? {
        val onTrial = state.pending?.id == id
        // current == id: the normal case. pending == id but current != id: a newer update installed
        // during this update's trial. A server rollback clears both, so a rolled-back id never returns.
        if (state.current != id && !onTrial) return null
        if (state.lastGood == id && !onTrial && state.pending == null) return null
        return state.copy(lastGood = id, pending = if (onTrial || state.current == id) null else state.pending)
    }
}
