import XCTest
@testable import OtaUpdateEngine

final class LaunchIdentityTests: XCTestCase {
    var dir: URL!
    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    }
    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: dir) }

    let sample = LaunchIdentity(pid: 4242, updateId: "rel-1", runtimeVersion: "1.0.0", channel: "production", deviceId: "dev-1")
    var file: URL { dir.appendingPathComponent("launch-identity.json") }

    func testWriteThenReadBack() throws {
        XCTAssertTrue(LaunchIdentity.write(dir: dir, sample))
        let o = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as! [String: Any]
        XCTAssertEqual(o["v"] as? Int, 1)
        XCTAssertEqual(o["pid"] as? Int, 4242)
        XCTAssertEqual(o["updateId"] as? String, "rel-1")
        XCTAssertEqual(o["runtimeVersion"] as? String, "1.0.0")
        XCTAssertEqual(o["channel"] as? String, "production")
        XCTAssertEqual(o["deviceId"] as? String, "dev-1")
        XCTAssertEqual(LaunchIdentity.read(dir: dir), sample)
    }

    func testBuiltInIsEmbedded() throws {
        var s = sample; s.updateId = nil
        LaunchIdentity.write(dir: dir, s)
        let o = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as! [String: Any]
        XCTAssertEqual(o["updateId"] as? String, "embedded")
        XCTAssertNil(LaunchIdentity.read(dir: dir)?.updateId)
    }

    func testOverwriteReplaces() {
        LaunchIdentity.write(dir: dir, sample)
        var s = sample; s.pid = 7; s.updateId = "rel-2"
        LaunchIdentity.write(dir: dir, s)
        XCTAssertEqual(LaunchIdentity.read(dir: dir), s)
    }

    func testFailureDoesNotThrow() {
        XCTAssertFalse(LaunchIdentity.write(dir: dir.appendingPathComponent("missing/deeper"), sample))
    }

    func testMissingOrBrokenReadsNil() throws {
        XCTAssertNil(LaunchIdentity.read(dir: dir))
        try Data("{not json".utf8).write(to: file)
        XCTAssertNil(LaunchIdentity.read(dir: dir))
    }
}
