import XCTest
@testable import OtaUpdateEngine

final class UpdateCheckerTests: XCTestCase {
    var dir: URL!
    let bundle = Data("bundle-v2".utf8)

    override func setUp() { StubProtocol.reset(); dir = tempDir() }

    var store: StateStore { StateStore(otaDir: dir) }

    let holder1 = TestKey(), holder2 = TestKey(), newKey = TestKey()
    var recovery: [Data] { [holder1.raw, holder2.raw] }

    func checker(channel: String = "production", runtime: String = "1.0.0", recoveryKeys: [Data] = [],
                 publicKey: Data? = TestSigner.publicKey) -> UpdateChecker {
        let f = URLSessionFetcher(configuration: StubProtocol.config())
        var config = OTAConfig(serverURL: URL(string: "http://stub.local")!, appId: "app_test", runtimeVersion: runtime,
                               publicKey: publicKey, recoveryKeys: recoveryKeys)
        config.channel = channel
        return UpdateChecker(config: config, store: store, downloader: UpdateDownloader(fetcher: f, otaDir: dir), fetcher: f)
    }

    func payload(id: String = "u2", createdAt: String = "2026-12-02T00:00:00.000Z", platform: String = "ios",
                 runtime: String = "1.0.0", sequence: Int64 = 5) -> Data {
        TestSigner.manifestJson(id: id, createdAt: createdAt, files: [("main.jsbundle", bundle)], platform: platform,
                                runtime: runtime, sequence: sequence, urlFor: { "http://files.local/files/\($0)" })
    }

    func query(_ r: URLRequest) -> [String: String] {
        let items = URLComponents(url: r.url!, resolvingAgainstBaseURL: false)!.queryItems ?? []
        return Dictionary(uniqueKeysWithValues: items.map { ($0.name, $0.value ?? "") })
    }

    func testCheckURLHasNativeQuery() {
        StubProtocol.enqueue(.init(status: 204))
        _ = checker(channel: "staging/beta").checkAndInstall(runningId: nil)
        let r = StubProtocol.requests[0]
        XCTAssertEqual(r.url!.path, "/v1/native/app_test/manifest")
        let q = query(r)
        XCTAssertEqual(q["platform"], "ios")
        XCTAssertEqual(q["runtimeVersion"], "1.0.0")
        XCTAssertEqual(q["channel"], "staging/beta")
        XCTAssertNotNil(q["deviceId"])
        XCTAssertNil(q["currentUpdateId"])
        StubProtocol.enqueue(.init(status: 204))
        _ = checker().checkAndInstall(runningId: "u1")
        XCTAssertEqual(query(StubProtocol.requests[1])["currentUpdateId"], "u1")
    }

    func testDeviceIdPersists() {
        StubProtocol.enqueue(.init(status: 204))
        StubProtocol.enqueue(.init(status: 204))
        _ = checker().checkAndInstall(runningId: nil)
        _ = checker().checkAndInstall(runningId: nil)
        let first = query(StubProtocol.requests[0])["deviceId"]!
        XCTAssertEqual(query(StubProtocol.requests[1])["deviceId"], first)
        XCTAssertEqual(store.read().deviceId, first)
        XCTAssertEqual(first.count, 36)
    }

    func testReleaseEnvelopeInstallsFromSignedUrls() {
        StubProtocol.enqueue(TestSigner.envelope("release", payload()))
        StubProtocol.enqueue(.init(body: bundle))
        XCTAssertEqual(checker().checkAndInstall(runningId: nil), .installed("u2"))
        XCTAssertEqual(store.read().current, "u2")
        XCTAssertEqual(StubProtocol.requests[1].url!.absoluteString, "http://files.local/files/\(TestSigner.sha256(bundle))")
    }

    func testRollbackEnvelope() throws {
        try set { $0.current = "u1"; $0.lastGood = "u1"; $0.highestSequence = 5; $0.sequenceScope = "app_test\n1.0.0" }
        StubProtocol.enqueue(TestSigner.envelope("rollback", TestSigner.rollbackJson(sequence: 6)))
        XCTAssertEqual(checker().checkAndInstall(runningId: "u1"), .rolledBack)
        let s = store.read()
        XCTAssertNil(s.current)
        XCTAssertNil(s.lastGood)
        XCTAssertEqual(s.rolledBackSequence, 6)
        StubProtocol.enqueue(TestSigner.envelope("rollback", payload()))
        guard case .rejected = checker().checkAndInstall(runningId: nil) else { return XCTFail("kind mismatch") }
        StubProtocol.enqueue(TestSigner.envelope("release", TestSigner.rollbackJson()))
        guard case .rejected = checker().checkAndInstall(runningId: nil) else { return XCTFail("kind mismatch") }
    }

    func testMalformedEnvelopeLeavesStateUnchanged() throws {
        try set { $0.current = "u1"; $0.lastGood = "u1" }
        StubProtocol.enqueue(TestSigner.envelope("surprise", payload()))
        guard case .rejected = checker().checkAndInstall(runningId: "u1") else { return XCTFail("unknown kind") }
        StubProtocol.enqueue(.init(body: Data(#"{"kind":"release","payload":"%%%","signature":"%%%","keyId":"main"}"#.utf8)))
        guard case .failed = checker().checkAndInstall(runningId: "u1") else { return XCTFail("bad base64") }
        StubProtocol.enqueue(.init(body: Data(#"{"payload":"","signature":""}"#.utf8)))
        guard case .failed = checker().checkAndInstall(runningId: "u1") else { return XCTFail("no kind") }
        XCTAssertEqual(store.read().current, "u1")
        XCTAssertEqual(StubProtocol.requests.count, 3)
    }

    func testWrongPlatformOrRuntimeRejectedBeforeDownload() {
        StubProtocol.enqueue(TestSigner.envelope("release", payload(platform: "android")))
        guard case .rejected = checker().checkAndInstall(runningId: nil) else { return XCTFail() }
        StubProtocol.enqueue(TestSigner.envelope("release", payload(runtime: "2.0.0")))
        guard case .rejected = checker().checkAndInstall(runningId: nil) else { return XCTFail() }
        XCTAssertNil(store.read().current)
        XCTAssertEqual(StubProtocol.requests.count, 2)
    }

    func testHTTP400IsFailed() throws {
        try set { $0.current = "u1"; $0.lastGood = "u1" }
        StubProtocol.enqueue(.init(status: 400, body: Data(#"{"error":{"code":"bad_request"}}"#.utf8)))
        guard case .failed = checker().checkAndInstall(runningId: "u1") else { return XCTFail() }
        XCTAssertEqual(store.read().current, "u1")
    }

    func installed(_ id: String, _ createdAt: String) throws {
        let d = dir.appendingPathComponent("updates/\(id)")
        try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        try Data("x".utf8).write(to: d.appendingPathComponent("main.jsbundle"))
        try TestSigner.manifestJson(id: id, createdAt: createdAt, files: [("main.jsbundle", Data("x".utf8))])
            .write(to: d.appendingPathComponent("manifest.json"))
    }

    func set(_ f: (inout EngineState) -> Void) throws { var s = EngineState.empty; f(&s); try store.write(s) }

    func testNoContentIsNoUpdate() {
        StubProtocol.enqueue(.init(status: 204))
        XCTAssertEqual(checker().checkAndInstall(runningId: nil), .noUpdate)
    }

    func testTamperedSignatureIsRejectedAndStateUnchanged() throws {
        try set { $0.current = "u1"; $0.lastGood = "u1" }
        let p = payload()
        StubProtocol.enqueue(TestSigner.envelope("release", p, signature: TestSigner.sign(p + Data(" ".utf8))))
        guard case .rejected = checker().checkAndInstall(runningId: "u1") else { return XCTFail() }
        XCTAssertEqual(store.read().current, "u1")
        XCTAssertEqual(StubProtocol.requests.count, 1)
    }

    func testBadIdIsIgnored() throws {
        try set { $0.badIds = ["u2"] }
        StubProtocol.enqueue(TestSigner.envelope("release", payload()))
        XCTAssertEqual(checker().checkAndInstall(runningId: nil), .noUpdate)
    }

    func testHtmlBodyFailsAndStateUnchanged() throws {
        try set { $0.current = "u1"; $0.lastGood = "u1" }
        StubProtocol.enqueue(.init(body: Data("<html>oops</html>".utf8)))
        guard case .failed = checker().checkAndInstall(runningId: "u1") else { return XCTFail() }
        XCTAssertEqual(store.read().current, "u1")
    }

    func testHashMismatchIsRejectedNotMarkedBad() {
        StubProtocol.enqueue(TestSigner.envelope("release", payload()))
        StubProtocol.enqueue(.init(body: Data("tampered!".utf8)))
        guard case .rejected = checker().checkAndInstall(runningId: nil) else { return XCTFail() }
        XCTAssertFalse(store.read().badIds.contains("u2"))
        XCTAssertFalse(FileManager.default.fileExists(atPath: dir.appendingPathComponent("downloads/u2").path))
    }

    func testCleanupKeepsCurrentAndLastGoodOnly() throws {
        try installed("u0", "2026-11-01T00:00:00.000Z")
        try installed("u1", "2026-12-01T00:00:00.000Z")
        try set { $0.current = "u1"; $0.lastGood = "u1" }
        StubProtocol.enqueue(TestSigner.envelope("release", payload()))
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
        StubProtocol.enqueue(TestSigner.envelope("release", payload()))
        StubProtocol.enqueue(.init(body: bundle))
        _ = checker().checkAndInstall(runningId: "u1")
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: dir.appendingPathComponent("updates").path).sorted(),
                       ["u0", "u1", "u2"])
    }

    func testFaultInjectionIsNotCompiledIntoNormalBuilds() {
        XCTAssertFalse(FaultPoints.isCompiledIn)
    }

    let scope = "app_test\n1.0.0"

    func seen(_ highest: Int64, _ f: (inout EngineState) -> Void = { _ in }) throws {
        try set { $0.highestSequence = highest; $0.sequenceScope = scope; f(&$0) }
    }

    func isReplay(_ r: CheckResult) -> Bool { if case .rejected(let m) = r { return m.hasPrefix("replay") }; return false }

    func testReleaseAtOrBelowTheHighestSequenceIsAReplay() throws {
        try seen(5) { $0.current = "u1"; $0.lastGood = "u1" }
        StubProtocol.enqueue(TestSigner.envelope("release", payload(sequence: 5)))
        XCTAssertTrue(isReplay(checker().checkAndInstall(runningId: "u1")))
        StubProtocol.enqueue(TestSigner.envelope("release", payload(sequence: 3)))
        XCTAssertTrue(isReplay(checker().checkAndInstall(runningId: "u1")))
        XCTAssertEqual(store.read().current, "u1")
        XCTAssertEqual(StubProtocol.requests.count, 2)
    }

    func testAcceptingAReleaseRaisesTheHighestSequence() {
        StubProtocol.enqueue(TestSigner.envelope("release", payload(sequence: 5)))
        StubProtocol.enqueue(.init(body: bundle))
        XCTAssertEqual(checker().checkAndInstall(runningId: nil), .installed("u2"))
        XCTAssertEqual(store.read().highestSequence, 5)
        XCTAssertEqual(store.read().sequenceScope, scope)
        StubProtocol.enqueue(TestSigner.envelope("release", payload(id: "u3", sequence: 7)))
        StubProtocol.enqueue(.init(body: bundle))
        XCTAssertEqual(checker().checkAndInstall(runningId: "u2"), .installed("u3"))
        XCTAssertEqual(store.read().highestSequence, 7)
    }

    func testRollbackAboveTheReleaseGoesToEmbedded() throws {
        try seen(5) { $0.current = "u2"; $0.lastGood = "u2" }
        StubProtocol.enqueue(TestSigner.envelope("rollback", TestSigner.rollbackJson(sequence: 6)))
        XCTAssertEqual(checker().checkAndInstall(runningId: "u2"), .rolledBack)
        XCTAssertNil(store.read().current)
        XCTAssertEqual(store.read().highestSequence, 6)
    }

    func testTheSameRollbackAgainIsAQuietNoUpdate() throws {
        try seen(6) { $0.rolledBackSequence = 6; $0.deviceId = "d-1" }
        let before = store.read()
        StubProtocol.enqueue(TestSigner.envelope("rollback", TestSigner.rollbackJson(sequence: 6)))
        XCTAssertEqual(checker().checkAndInstall(runningId: nil), .noUpdate)
        XCTAssertEqual(store.read(), before)
    }

    func testAnOlderRollbackIsAReplay() throws {
        try seen(5) { $0.current = "u2"; $0.lastGood = "u2" }
        StubProtocol.enqueue(TestSigner.envelope("rollback", TestSigner.rollbackJson(sequence: 4)))
        XCTAssertTrue(isReplay(checker().checkAndInstall(runningId: "u2")))
        XCTAssertEqual(store.read().current, "u2")
    }

    func testANewScopeResetsTheHighestSequence() throws {
        try set { $0.highestSequence = 50; $0.sequenceScope = "app_other\n1.0.0" }
        StubProtocol.enqueue(TestSigner.envelope("release", payload(sequence: 5)))
        StubProtocol.enqueue(.init(body: bundle))
        XCTAssertEqual(checker().checkAndInstall(runningId: nil), .installed("u2"))
        XCTAssertEqual(store.read().highestSequence, 5)
        XCTAssertEqual(store.read().sequenceScope, scope)
    }

    func testRollbackAfterAnInterruptedDownloadCleansThePartialFiles() throws {
        let part = dir.appendingPathComponent("downloads/u2")
        try FileManager.default.createDirectory(at: part, withIntermediateDirectories: true)
        try Data("part".utf8).write(to: part.appendingPathComponent("main.jsbundle"))
        try seen(5) { $0.current = "u1"; $0.lastGood = "u1" }
        StubProtocol.enqueue(TestSigner.envelope("rollback", TestSigner.rollbackJson(sequence: 6)))
        XCTAssertEqual(checker().checkAndInstall(runningId: "u1"), .rolledBack)
        XCTAssertFalse(FileManager.default.fileExists(atPath: part.path))
    }

    func testBundleURLTwiceCountsOneAttempt() {
        var attempts = 0
        let once = LaunchOnce { attempts += 1; return URL(fileURLWithPath: "/path/\(attempts)") }
        XCTAssertEqual(once.get(), URL(fileURLWithPath: "/path/1"))
        XCTAssertEqual(once.get(), URL(fileURLWithPath: "/path/1"))
        XCTAssertEqual(attempts, 1)
        let none = LaunchOnce { attempts += 1; return nil }
        XCTAssertNil(none.get())
        XCTAssertNil(none.get())
        XCTAssertEqual(attempts, 2)
    }

    // MARK: Recovery keys

    func certified(serial: Int64, by: TestKey? = nil, sequence: Int64 = 5, runtime: String = "1.0.0") -> StubProtocol.Canned {
        let p = payload(runtime: runtime, sequence: sequence)
        return TestSigner.envelope("release", p, signature: newKey.sign(p),
                                   keyCertificate: keyCertificate(by: by ?? holder2, key: newKey.raw, serial: serial))
    }

    func rejected(_ r: CheckResult) -> Bool { if case .rejected = r { return true }; return false }

    func testACertifiedKeyVerifiesTheReleaseAndItsSerialIsStored() {
        StubProtocol.enqueue(certified(serial: 2))
        StubProtocol.enqueue(.init(body: bundle))
        XCTAssertEqual(checker(recoveryKeys: recovery).checkAndInstall(runningId: nil), .installed("u2"))
        XCTAssertEqual(store.read().keySerial, 2)
        XCTAssertEqual(store.read().keySerialAppId, "app_test")
    }

    func testAfterSerial2TheEmbeddedKeyIsRefused() throws {
        try set { $0.keySerial = 2; $0.keySerialAppId = "app_test" }
        StubProtocol.enqueue(TestSigner.envelope("release", payload()))
        XCTAssertTrue(rejected(checker(recoveryKeys: recovery).checkAndInstall(runningId: nil)))
        XCTAssertNil(store.read().current)
    }

    func testTheEmbeddedKeyWorksWhileTheStoredSerialIsAtMost1() throws {
        try set { $0.keySerial = 1; $0.keySerialAppId = "app_test" }
        StubProtocol.enqueue(TestSigner.envelope("release", payload()))
        StubProtocol.enqueue(.init(body: bundle))
        XCTAssertEqual(checker(recoveryKeys: recovery).checkAndInstall(runningId: nil), .installed("u2"))
    }

    func testASerialBelowTheStoredOneIsRefused() throws {
        try set { $0.keySerial = 3; $0.keySerialAppId = "app_test" }
        StubProtocol.enqueue(certified(serial: 2))
        XCTAssertTrue(rejected(checker(recoveryKeys: recovery).checkAndInstall(runningId: nil)))
        XCTAssertEqual(store.read().keySerial, 3)
    }

    func testACertificateByAnUnknownKeyIsRefused() {
        StubProtocol.enqueue(certified(serial: 2, by: TestKey()))
        XCTAssertTrue(rejected(checker(recoveryKeys: recovery).checkAndInstall(runningId: nil)))
        XCTAssertEqual(store.read().keySerial, 0)
    }

    func testAReleaseNotSignedByTheCertifiedKeyIsRefused() {
        let p = payload()
        StubProtocol.enqueue(TestSigner.envelope("release", p, keyCertificate: keyCertificate(by: holder1, key: newKey.raw, serial: 2)))
        XCTAssertTrue(rejected(checker(recoveryKeys: recovery).checkAndInstall(runningId: nil)))
        XCTAssertEqual(store.read().keySerial, 0)
    }

    func testTheSerialSurvivesARuntimeChange() throws {
        try set { $0.keySerial = 2; $0.keySerialAppId = "app_test"; $0.sequenceScope = "app_test\n1.0.0" }
        StubProtocol.enqueue(TestSigner.envelope("release", payload(runtime: "2.0.0")))
        XCTAssertTrue(rejected(checker(runtime: "2.0.0", recoveryKeys: recovery).checkAndInstall(runningId: nil)))
        StubProtocol.enqueue(certified(serial: 2, runtime: "2.0.0"))
        StubProtocol.enqueue(.init(body: bundle))
        XCTAssertEqual(checker(runtime: "2.0.0", recoveryKeys: recovery).checkAndInstall(runningId: nil), .installed("u2"))
    }

    func testAnotherAppsSerialDoesNotCount() throws {
        try set { $0.keySerial = 9; $0.keySerialAppId = "app_other" }
        StubProtocol.enqueue(TestSigner.envelope("release", payload()))
        StubProtocol.enqueue(.init(body: bundle))
        XCTAssertEqual(checker(recoveryKeys: recovery).checkAndInstall(runningId: nil), .installed("u2"))
    }

    func testNoEmbeddedKeyAndNoCertificateIsRefused() {
        StubProtocol.enqueue(TestSigner.envelope("release", payload()))
        XCTAssertTrue(rejected(checker(recoveryKeys: recovery, publicKey: nil).checkAndInstall(runningId: nil)))
    }

    func testARollbackIsVerifiedWithTheCertifiedKey() throws {
        try seen(5) { $0.current = "u1"; $0.lastGood = "u1" }
        let p = TestSigner.rollbackJson(sequence: 6)
        StubProtocol.enqueue(TestSigner.envelope("rollback", p, signature: newKey.sign(p),
                                                 keyCertificate: keyCertificate(by: holder1, key: newKey.raw, serial: 2)))
        XCTAssertEqual(checker(recoveryKeys: recovery, publicKey: nil).checkAndInstall(runningId: "u1"), .rolledBack)
        XCTAssertEqual(store.read().keySerial, 2)
    }

    func testAnAppWithoutRecoveryKeysIgnoresKeyCertificate() {
        StubProtocol.enqueue(TestSigner.envelope("release", payload(), keyCertificate: (Data("garbage".utf8), Data(count: 64))))
        StubProtocol.enqueue(.init(body: bundle))
        XCTAssertEqual(checker().checkAndInstall(runningId: nil), .installed("u2"))
        XCTAssertEqual(store.read().keySerial, 0)
    }
}
