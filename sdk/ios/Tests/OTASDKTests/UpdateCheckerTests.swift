import XCTest
@testable import OTASDK

final class UpdateCheckerTests: XCTestCase {
    var dir: URL!
    let bundle = Data("bundle-v2".utf8)

    override func setUp() { StubProtocol.reset(); dir = tempDir() }

    var store: StateStore { StateStore(otaDir: dir) }

    func checker() -> UpdateChecker {
        let f = URLSessionFetcher(configuration: StubProtocol.config())
        let config = OTAConfig(serverURL: URL(string: "http://stub.local")!, runtimeVersion: "poc-2",
                               publicKey: TestSigner.publicKey)
        return UpdateChecker(config: config, store: store, downloader: UpdateDownloader(fetcher: f, otaDir: dir), fetcher: f)
    }

    func payload(id: String = "u2", createdAt: String = "2026-12-02T00:00:00.000Z", platform: String = "ios") -> Data {
        TestSigner.manifestJson(id: id, createdAt: createdAt, files: [("main.jsbundle", bundle)], platform: platform)
    }

    func installed(_ id: String, _ createdAt: String) throws {
        let d = dir.appendingPathComponent("updates/\(id)")
        try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        try Data("x".utf8).write(to: d.appendingPathComponent("main.jsbundle"))
        try TestSigner.manifestJson(id: id, createdAt: createdAt, files: [("main.jsbundle", Data("x".utf8))])
            .write(to: d.appendingPathComponent("manifest.json"))
    }

    func set(_ f: (inout EngineState) -> Void) throws { var s = EngineState.empty; f(&s); try store.write(s) }

    func testInstallsNewerUpdateAndSetsCurrent() {
        StubProtocol.enqueue(TestSigner.envelope("update", payload()))
        StubProtocol.enqueue(.init(body: bundle))
        XCTAssertEqual(checker().checkAndInstall(runningId: nil), .installed("u2"))
        XCTAssertEqual(store.read().current, "u2")
        XCTAssertTrue(StubProtocol.requests[0].url!.absoluteString
            .hasPrefix("http://stub.local/api/manifest?platform=ios&runtimeVersion=poc-2"))
    }

    func testNoContentIsNoUpdate() {
        StubProtocol.enqueue(.init(status: 204))
        XCTAssertEqual(checker().checkAndInstall(runningId: nil), .noUpdate)
    }

    func testTamperedSignatureIsRejectedAndStateUnchanged() throws {
        try set { $0.current = "u1"; $0.lastGood = "u1" }
        let p = payload()
        StubProtocol.enqueue(TestSigner.envelope("update", p, signature: TestSigner.sign(p + Data(" ".utf8))))
        guard case .rejected = checker().checkAndInstall(runningId: "u1") else { return XCTFail() }
        XCTAssertEqual(store.read().current, "u1")
        XCTAssertEqual(StubProtocol.requests.count, 1)
    }

    func testOlderCreatedAtIsIgnored() throws {
        try installed("u1", "2026-12-05T00:00:00.000Z")
        try set { $0.current = "u1"; $0.lastGood = "u1" }
        StubProtocol.enqueue(TestSigner.envelope("update", payload()))
        XCTAssertEqual(checker().checkAndInstall(runningId: "u1"), .noUpdate)
        XCTAssertEqual(StubProtocol.requests.count, 1)
    }

    func testCreatedAtNotAfterRolledBackAtIsIgnored() throws {
        try set { $0.rolledBackAtMillis = try! Manifest.parseIso("2026-12-02T00:00:00.000Z") }
        StubProtocol.enqueue(TestSigner.envelope("update", payload()))
        XCTAssertEqual(checker().checkAndInstall(runningId: nil), .noUpdate)
    }

    func testBadIdIsIgnored() throws {
        try set { $0.badIds = ["u2"] }
        StubProtocol.enqueue(TestSigner.envelope("update", payload()))
        XCTAssertEqual(checker().checkAndInstall(runningId: nil), .noUpdate)
    }

    func testWrongPlatformIsRejected() {
        StubProtocol.enqueue(TestSigner.envelope("update", payload(platform: "android")))
        guard case .rejected = checker().checkAndInstall(runningId: nil) else { return XCTFail() }
        XCTAssertNil(store.read().current)
    }

    func testDirectiveClearsCurrentAndLastGoodAndSetsRolledBackAt() throws {
        try set { $0.current = "u1"; $0.lastGood = "u1" }
        let d = Data(#"{"type":"rollBackToEmbedded","createdAt":"2026-12-09T00:00:00.000Z"}"#.utf8)
        StubProtocol.enqueue(TestSigner.envelope("directive", d))
        XCTAssertEqual(checker().checkAndInstall(runningId: "u1"), .rolledBack)
        let s = store.read()
        XCTAssertNil(s.current)
        XCTAssertNil(s.lastGood)
        XCTAssertEqual(s.rolledBackAtMillis, try Manifest.parseIso("2026-12-09T00:00:00.000Z"))
    }

    func testHtmlBodyFailsAndStateUnchanged() throws {
        try set { $0.current = "u1"; $0.lastGood = "u1" }
        StubProtocol.enqueue(.init(body: Data("<html>oops</html>".utf8)))
        guard case .failed = checker().checkAndInstall(runningId: "u1") else { return XCTFail() }
        XCTAssertEqual(store.read().current, "u1")
    }

    func testHashMismatchIsRejectedNotMarkedBad() {
        StubProtocol.enqueue(TestSigner.envelope("update", payload()))
        StubProtocol.enqueue(.init(body: Data("tampered!".utf8)))
        guard case .rejected = checker().checkAndInstall(runningId: nil) else { return XCTFail() }
        XCTAssertFalse(store.read().badIds.contains("u2"))
        XCTAssertFalse(FileManager.default.fileExists(atPath: dir.appendingPathComponent("downloads/u2").path))
    }

    func testCleanupKeepsCurrentAndLastGoodOnly() throws {
        try installed("u0", "2026-11-01T00:00:00.000Z")
        try installed("u1", "2026-12-01T00:00:00.000Z")
        try set { $0.current = "u1"; $0.lastGood = "u1" }
        StubProtocol.enqueue(TestSigner.envelope("update", payload()))
        StubProtocol.enqueue(.init(body: bundle))
        _ = checker().checkAndInstall(runningId: "u1")
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: dir.appendingPathComponent("updates").path).sorted(),
                       ["u1", "u2"])
    }

    // Torture finding 3: cleanup deleted the folder of the update the process was running (pending, not yet
    // lastGood); React Native then crashed opening its bundle.
    func testCleanupNeverDeletesTheRunningUpdate() throws {
        try installed("u0", "2026-11-01T00:00:00.000Z")
        try installed("u1", "2026-12-01T00:00:00.000Z")
        try set { $0.current = "u1"; $0.lastGood = "u0"; $0.pending = PendingLaunch(id: "u1", startedUnhealthy: 1, handlerFailed: false) }
        StubProtocol.enqueue(TestSigner.envelope("update", payload()))
        StubProtocol.enqueue(.init(body: bundle))
        _ = checker().checkAndInstall(runningId: "u1")
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: dir.appendingPathComponent("updates").path).sorted(),
                       ["u0", "u1", "u2"])
    }

    func testFaultInjectionIsNotCompiledIntoNormalBuilds() {
        XCTAssertFalse(FaultPoints.isCompiledIn)
    }
}
