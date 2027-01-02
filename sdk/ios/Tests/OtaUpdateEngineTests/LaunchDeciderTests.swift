import XCTest
@testable import OtaUpdateEngine

final class LaunchDeciderTests: XCTestCase {
    let bin = "1|1.0"
    var updatesDir: URL!
    var manifests: [String: Manifest] = [:]

    override func setUpWithError() throws {
        updatesDir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: updatesDir, withIntermediateDirectories: true)
        manifests = [:]
    }

    func install(_ id: String, size: Int64 = 5, writeBytes: Int = 5) throws {
        let d = updatesDir.appendingPathComponent(id)
        try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        try Data(count: writeBytes).write(to: d.appendingPathComponent("main.jsbundle"))
        manifests[id] = Manifest(id: id, createdAtMillis: 0, runtimeVersion: "poc-2", platform: "ios", sequence: 1,
                                 launchAsset: ManifestFile(path: "main.jsbundle", sha256: "00", size: size, url: "http://unused.invalid/00"), assets: [])
    }

    func state(current: String? = nil, lastGood: String? = nil, pending: PendingLaunch? = nil,
               bad: Set<String> = []) -> EngineState {
        EngineState(current: current, lastGood: lastGood, pending: pending, badIds: bad,
                    rolledBackSequence: nil, binaryId: bin)
    }

    func decide(_ s: EngineState, binaryId: String? = nil) -> LaunchDecision {
        LaunchDecider.decide(state: s, binaryId: binaryId ?? bin, updatesDir: updatesDir) { self.manifests[$0] }
    }

    func testFreshInstallLaunchesBuiltIn() {
        let d = decide(.empty)
        XCTAssertNil(d.bundleURL)
        XCTAssertNil(d.updateId)
        XCTAssertEqual(d.newState.binaryId, bin)
    }

    func testProvenCurrentLaunchesItsBundle() throws {
        try install("u1")
        let d = decide(state(current: "u1", lastGood: "u1"))
        XCTAssertEqual(d.bundleURL?.path, updatesDir.appendingPathComponent("u1/main.jsbundle").path)
        XCTAssertNil(d.newState.pending)
    }

    func testFirstLaunchOfNewUpdateSetsPendingToOne() throws {
        try install("u2")
        let d = decide(state(current: "u2"))
        XCTAssertEqual(d.newState.pending, PendingLaunch(id: "u2", startedUnhealthy: 1, handlerFailed: false))
    }

    func testSecondStartSetsPendingToTwo() throws {
        try install("u2")
        let d = decide(state(current: "u2", pending: PendingLaunch(id: "u2", startedUnhealthy: 1, handlerFailed: false)))
        XCTAssertEqual(d.updateId, "u2")
        XCTAssertEqual(d.newState.pending?.startedUnhealthy, 2)
    }

    func testThirdStartRollsBackToLastGoodAndMarksBad() throws {
        try install("u1"); try install("u2")
        let d = decide(state(current: "u2", lastGood: "u1",
                             pending: PendingLaunch(id: "u2", startedUnhealthy: 2, handlerFailed: false)))
        XCTAssertEqual(d.updateId, "u1")
        XCTAssertEqual(d.newState.current, "u1")
        XCTAssertTrue(d.newState.badIds.contains("u2"))
        XCTAssertNil(d.newState.pending)
    }

    func testHandlerFailedRollsBackOnNextLaunch() throws {
        try install("u1"); try install("u2")
        let d = decide(state(current: "u2", lastGood: "u1",
                             pending: PendingLaunch(id: "u2", startedUnhealthy: 1, handlerFailed: true)))
        XCTAssertEqual(d.updateId, "u1")
        XCTAssertTrue(d.newState.badIds.contains("u2"))
    }

    func testRollbackWithNoLastGoodLaunchesBuiltIn() throws {
        try install("u2")
        let d = decide(state(current: "u2", pending: PendingLaunch(id: "u2", startedUnhealthy: 1, handlerFailed: true)))
        XCTAssertNil(d.bundleURL)
        XCTAssertNil(d.newState.current)
        XCTAssertTrue(d.newState.badIds.contains("u2"))
    }

    func testMissingBundleFallsBackToLastGood() throws {
        try install("u1")
        var m = manifests["u1"]!
        m.id = "u2"
        manifests["u2"] = m
        let d = decide(state(current: "u2", lastGood: "u1"))
        XCTAssertEqual(d.updateId, "u1")
        XCTAssertEqual(d.newState.current, "u1")
    }

    func testSizeMismatchLaunchesBuiltInWhenNoLastGood() throws {
        try install("u2", size: 5, writeBytes: 3)
        let d = decide(state(current: "u2"))
        XCTAssertNil(d.bundleURL)
        XCTAssertNil(d.newState.current)
    }

    func testMissingManifestLaunchesBuiltIn() throws {
        let d = updatesDir.appendingPathComponent("u2")
        try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        try Data(count: 5).write(to: d.appendingPathComponent("main.jsbundle"))
        XCTAssertNil(decide(state(current: "u2")).bundleURL)
    }

    func testBinaryChangeResetsStateAndAsksForWipe() throws {
        try install("u1")
        let d = decide(state(current: "u1", lastGood: "u1"), binaryId: "2|1.1")
        XCTAssertNil(d.bundleURL)
        XCTAssertTrue(d.wipeUpdates)
        var expected = EngineState.empty
        expected.binaryId = "2|1.1"
        XCTAssertEqual(d.newState, expected)
    }

    func testBinaryChangeKeepsTheDeviceId() throws {
        // spec §6.2: deviceId survives updates, not reinstalls, so the rollout bucket stays the same.
        var st = state(current: "u1")
        st.deviceId = "dev-1"
        let d = decide(st, binaryId: "2|1.1")
        XCTAssertTrue(d.wipeUpdates)
        XCTAssertEqual(d.newState.deviceId, "dev-1")
    }

    func testBinaryChangeKeepsTheHighestKeySerial() throws {
        // A store update must not undo a recovery rotation: the retired key stays refused.
        var st = state(current: "u1")
        st.keySerial = 2
        st.keySerialAppId = "app_test"
        let d = decide(st, binaryId: "2|1.1")
        XCTAssertTrue(d.wipeUpdates)
        XCTAssertEqual(d.newState.keySerial, 2)
        XCTAssertEqual(d.newState.keySerialAppId, "app_test")
    }

    func testBadIdIsNeverLaunched() throws {
        try install("u2")
        XCTAssertNil(decide(state(current: "u2", bad: ["u2"])).bundleURL)
    }
}
