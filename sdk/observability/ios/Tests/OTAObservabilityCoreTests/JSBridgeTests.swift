import XCTest
@testable import OTAObservabilityCore

final class JSBridgeTests: XCTestCase {
    var dir: URL!
    var emitted: [SessionInfo] = []
    override func setUp() { dir = tempDir(); emitted = [] }
    override func tearDown() { Obs.uninstallForTests(); try? FileManager.default.removeItem(at: dir) }

    func start() -> ObsCore {
        let clock = FakeClock()
        let config = ObsConfig(ingestKey: "oik_k", appId: "app_x", serverURL: URL(string: "https://api.example")!)
        let q = DiskQueue(dir: dir.appendingPathComponent("q"), now: { clock() })
        let identity = Identity(obsDir: dir.appendingPathComponent("obs"), engineDir: dir.appendingPathComponent("ota"),
                                base: StaticIdentity(appId: "app_x", platform: "ios", nativeVersion: "1.0.0", nativeBuild: "7"), now: { clock() })
        let sessions = Sessions(dir: dir.appendingPathComponent("obs"), now: { clock() }) { [weak self] in self?.emitted.append($0) }
        sessions.onActive()
        let core = ObsCore(config: config, queue: q, breadcrumbs: Breadcrumbs(), identity: identity, sender: Sender(config: config, queue: q, now: { clock() }),
                           device: DeviceInfo(model: "iPhone17,3", osVersion: "26.4", arch: "x86_64"), sessions: sessions)
        Obs.install(core)
        return core
    }

    let jsError = """
    {"eventId":"e1","type":"error","timestamp":"2026-12-30T10:00:00.000Z","level":"fatal",
     "exception":{"type":"TypeError","value":"x","mechanism":"js","handled":false},
     "jsStack":"TypeError: x","bundle":{"updateId":"r1"},"tags":{"token":"abc","screen":"Home"}}
    """

    func testJSEventGetsIdentityDeviceBreadcrumbsAndIsScrubbed() throws {
        let core = start()
        Obs.setJSIdentity(#"{"updateId":"r1","runtimeVersion":"1.0.0","channel":"production"}"#)
        Obs.addJSBreadcrumb(#"{"timestamp":"2026-12-30T09:59:59.000Z","category":"console","message":"warn: x"}"#)
        XCTAssertTrue(Obs.captureJS(jsError, fatal: true))
        let stored = try JSONSerialization.jsonObject(with: Data(XCTUnwrap(core.queue.batch().first).json.utf8)) as! [String: Any]
        let identity = stored["identity"] as! [String: Any]
        XCTAssertEqual(identity["updateId"] as? String, "r1")
        XCTAssertEqual(identity["identitySource"] as? String, "js")
        XCTAssertEqual((stored["device"] as! [String: Any])["model"] as? String, "iPhone17,3")
        XCTAssertEqual(((stored["breadcrumbs"] as! [[String: Any]]).first)?["message"] as? String, "warn: x")
        XCTAssertEqual((stored["tags"] as! [String: Any])["token"] as? String, "[redacted]")
        XCTAssertEqual(emitted.last?.status, "crashed")
    }

    /// A JS error before the reporter is built (it's built on the background queue) builds it.
    func testCaptureJSBuildsTheReporterOnDemand() throws {
        var built: ObsCore?
        Obs.ensureCore = { built = self.start() }
        XCTAssertTrue(Obs.captureJS(jsError, fatal: false))
        XCTAssertEqual(try XCTUnwrap(built).queue.batch().count, 1)
    }

    func testSetJSIdentityBuildsTheReporterOnDemand() {
        Obs.ensureCore = { _ = self.start() }
        Obs.setJSIdentity(#"{"updateId":"expo-1","runtimeVersion":"1.0.0","channel":"main"}"#)
        XCTAssertEqual(Obs.core?.identity.resolve(pid: ProcessInfo.processInfo.processIdentifier).updateId, "expo-1")
    }

    func testNonFatalMarksSessionErrored() {
        _ = start()
        Obs.captureJS(jsError.replacingOccurrences(of: "\"fatal\"", with: "\"error\""), fatal: false)
        XCTAssertEqual(emitted.last?.status, "errored")
    }

    func testBadJSONOrNotStartedIsIgnored() {
        XCTAssertFalse(Obs.captureJS(jsError, fatal: false))
        _ = start()
        XCTAssertFalse(Obs.captureJS("{not json", fatal: false))
        Obs.addJSBreadcrumb("nope")
        Obs.setJSIdentity("nope")
    }
}
