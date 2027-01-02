import XCTest
@testable import OtaUpdateEngine

final class HealthTransitionTests: XCTestCase {
    private let pendingA = PendingLaunch(id: "A", startedUnhealthy: 1, handlerFailed: false)

    private func state(current: String? = nil, lastGood: String? = nil, pending: PendingLaunch? = nil,
                       rolledBackSequence: Int64? = nil) -> EngineState {
        var s = EngineState.empty
        s.current = current; s.lastGood = lastGood; s.pending = pending; s.rolledBackSequence = rolledBackSequence
        return s
    }

    func testRunningPendingUpdateBecomesLastGood() {
        let s = state(current: "A", lastGood: "Z", pending: pendingA)
        XCTAssertEqual(HealthTransition.healthy(s, id: "A"), state(current: "A", lastGood: "A"))
    }

    func testRunningUpdateStillBecomesLastGoodWhenANewerOneInstalledDuringItsTrial() {
        let s = state(current: "B", lastGood: "Z", pending: pendingA)
        XCTAssertEqual(HealthTransition.healthy(s, id: "A"), state(current: "B", lastGood: "A"))
    }

    func testNothingChangesAfterAServerRollback() {
        XCTAssertNil(HealthTransition.healthy(state(rolledBackSequence: 5), id: "A"))
    }

    func testNothingChangesWhenAlreadyLastGood() {
        XCTAssertNil(HealthTransition.healthy(state(current: "A", lastGood: "A"), id: "A"))
    }

    func testAnotherUpdatesPendingTrialIsLeftAlone() {
        let s = state(current: "B", lastGood: "Z", pending: PendingLaunch(id: "B", startedUnhealthy: 0, handlerFailed: false))
        XCTAssertNil(HealthTransition.healthy(s, id: "A"))
    }
}
