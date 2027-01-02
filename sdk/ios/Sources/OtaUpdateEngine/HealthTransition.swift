/// State change when the update this process launched proves healthy.
enum HealthTransition {
    /// The new state, or nil when nothing should change.
    static func healthy(_ state: EngineState, id: String) -> EngineState? {
        let onTrial = state.pending?.id == id
        // current == id: the normal case. pending == id but current != id: a newer update installed
        // during this update's trial. A server rollback clears both, so a rolled-back id never returns.
        guard state.current == id || onTrial else { return nil }
        if state.lastGood == id, !onTrial, state.pending == nil { return nil }
        var s = state
        s.lastGood = id
        if onTrial || state.current == id { s.pending = nil }
        return s
    }
}
