import XCTest
@testable import OtaUpdateEngine

final class StateStoreTests: XCTestCase {
    var dir: URL!
    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    }
    override func tearDownWithError() throws {
        try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: dir.path)
        try? FileManager.default.removeItem(at: dir)
    }
    var stateFile: URL { dir.appendingPathComponent("state.json") }
    var store: StateStore { StateStore(otaDir: dir) }

    func testMissingFileIsEmpty() { XCTAssertEqual(store.read(), .empty) }

    func testZeroLengthIsEmpty() throws {
        try Data().write(to: stateFile)
        XCTAssertEqual(store.read(), .empty)
    }

    func testTruncatedJsonIsEmpty() throws {
        try Data("{\"current\":\"abc".utf8).write(to: stateFile)
        XCTAssertEqual(store.read(), .empty)
    }

    func testGarbageBytesAreEmpty() throws {
        try Data([0, 255, 7, 42, 128]).write(to: stateFile)
        XCTAssertEqual(store.read(), .empty)
    }

    func testRoundTrip() throws {
        let s = EngineState(current: "u2", lastGood: "u1",
                            pending: PendingLaunch(id: "u2", startedUnhealthy: 1, handlerFailed: true),
                            badIds: ["u0"], rolledBackSequence: 123, binaryId: "1|1.0", deviceId: "d-1",
                            highestSequence: 7, sequenceScope: "app_test\n1.0.0",
                            keySerial: 3, keySerialAppId: "app_test")
        try store.write(s)
        XCTAssertEqual(store.read(), s)
    }

    func testWriteLeavesNoTempFile() throws {
        var s = EngineState.empty
        s.current = "u1"
        try store.write(s)
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: dir.path), ["state.json"])
    }

    func testWriteIntoReadOnlyDirThrowsAndKeepsOldFile() throws {
        var old = EngineState.empty
        old.current = "old"
        try store.write(old)
        try FileManager.default.setAttributes([.posixPermissions: 0o555], ofItemAtPath: dir.path)
        var new = EngineState.empty
        new.current = "new"
        XCTAssertThrowsError(try store.write(new))
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: dir.path)
        XCTAssertEqual(store.read().current, "old")
    }

    func testStateWithoutVersion2IsDiscarded() throws {
        try FileManager.default.createDirectory(at: stateFile.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(#"{"current":"u1","lastGood":"u1","badIds":[],"rolledBackAtMillis":5,"binaryId":"b"}"#.utf8).write(to: stateFile)
        XCTAssertEqual(store.read(), .empty)
    }

    func testWrittenStateCarriesVersion2() throws {
        var s = EngineState.empty
        s.current = "u1"
        try store.write(s)
        let o = try JSONSerialization.jsonObject(with: Data(contentsOf: stateFile)) as! [String: Any]
        XCTAssertEqual(o["version"] as? Int, 2)
    }

    func testStateWrittenBeforeKeySerialsReadsSerialZero() throws {
        let old = #"{"current":"u1","lastGood":"u1","badIds":[],"highestSequence":4,"sequenceScope":"s","version":2}"#
        try Data(old.utf8).write(to: stateFile)
        let s = store.read()
        XCTAssertEqual(s.current, "u1")
        XCTAssertEqual(s.keySerial, 0)
        XCTAssertNil(s.keySerialAppId)
    }
}
