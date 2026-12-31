import XCTest
@testable import OTAObservabilityCore

final class CoreTests: XCTestCase {
    var dir: URL!
    override func setUp() { dir = tempDir() }
    override func tearDown() { try? FileManager.default.removeItem(at: dir) }

    let base = StaticIdentity(appId: "app_x", platform: "ios", nativeVersion: "1.0.0", nativeBuild: "7")

    func testBreadcrumbsKeepLast100() {
        let b = Breadcrumbs()
        for i in 0..<150 { b.add(Breadcrumb(timestamp: "t", category: "app", message: "m\(i)")) }
        let all = b.snapshot()
        XCTAssertEqual(all.count, 100)
        XCTAssertEqual(all.first?.message, "m50")
    }

    func testQueueOldestFirstCappedAndTrimmed() {
        let clock = FakeClock()
        let q = DiskQueue(dir: dir, maxBytes: 1000, now: { clock() })
        let big = String(repeating: "x", count: 300)
        for i in 0..<5 { clock.now += 1; q.add("{\"n\":\(i),\"p\":\"\(big)\"}") }
        XCTAssertEqual(q.batch().map { String($0.json.dropFirst(5).prefix(1)) }, ["2", "3", "4"])
        let q2 = DiskQueue(dir: tempDir(), now: { clock() })
        for i in 0..<120 { clock.now += 1; q2.add("{\"n\":\(i)}") }
        let b = q2.batch()
        XCTAssertEqual(b.count, 100)
        XCTAssertEqual(b.first?.json, "{\"n\":0}")
        q2.remove(b)
        XCTAssertEqual(q2.batch().count, 20)
    }

    func testQueueDropsOlderThan72h() {
        let clock = FakeClock()
        let q = DiskQueue(dir: dir, now: { clock() })
        q.add("{\"old\":1}")
        clock.now += 73 * 3600 * 1000
        q.add("{\"new\":1}")
        XCTAssertEqual(q.batch().map(\.json), ["{\"new\":1}"])
    }

    func engineFile(pid: Int32, update: String) throws {
        let ota = dir.appendingPathComponent("ota")
        try FileManager.default.createDirectory(at: ota, withIntermediateDirectories: true)
        let json: [String: Any] = ["v": 1, "pid": Int(pid), "updateId": update, "runtimeVersion": "1.0.0", "channel": "production", "deviceId": "dev-1"]
        try JSONSerialization.data(withJSONObject: json).write(to: ota.appendingPathComponent("launch-identity.json"))
    }

    func identity() -> Identity { Identity(obsDir: dir.appendingPathComponent("obs"), engineDir: dir.appendingPathComponent("ota"), base: base) }

    /// The engine writes its launch file after crash reporting started.
    func testLaunchRecordIsRefreshedWhenTheEngineWritesLater() throws {
        let id = identity()
        _ = id.startLaunch(pid: 7)
        XCTAssertFalse(id.refresh(pid: 7))
        try engineFile(pid: 7, update: "rel-1")
        XCTAssertTrue(id.refresh(pid: 7))
        XCTAssertEqual(identity().forPid(7).updateId, "rel-1")
        XCTAssertEqual(identity().forPid(7).identitySource, "native")
        XCTAssertFalse(id.refresh(pid: 7))
    }

    func testForPidFallsBackToTheEngineFileOfThatPid() throws {
        _ = identity().startLaunch(pid: 7)
        try engineFile(pid: 7, update: "rel-1")
        XCTAssertEqual(identity().forPid(7).updateId, "rel-1")
        try engineFile(pid: 8, update: "rel-2")
        XCTAssertNil(identity().forPid(7).updateId)
    }

    func testIdentitySelection() throws {
        try engineFile(pid: 100, update: "rel-1")
        let id = identity()
        XCTAssertEqual(id.resolve(pid: 100).updateId, "rel-1")
        XCTAssertEqual(id.resolve(pid: 100).identitySource, "native")
        XCTAssertEqual(id.resolve(pid: 100).installId, "dev-1")
        XCTAssertEqual(id.resolve(pid: 200).identitySource, "late")
        id.setFromJS(pid: 200, JSIdentity(updateId: "expo-1", runtimeVersion: "1.0.0", channel: "main"))
        XCTAssertEqual(id.resolve(pid: 200).updateId, "expo-1")
        XCTAssertEqual(id.resolve(pid: 200).identitySource, "js")
    }

    func testOtaBreadcrumbOnChangedUpdate() throws {
        try engineFile(pid: 100, update: "rel-1")
        XCTAssertNil(identity().startLaunch(pid: 100))
        try engineFile(pid: 101, update: "rel-2")
        XCTAssertEqual(identity().startLaunch(pid: 101)?.message, "launched rel-2 (was rel-1)")
        XCTAssertEqual(identity().forPid(100).updateId, "rel-1")
        XCTAssertEqual(identity().forPid(999).identitySource, "unknown")
    }

    final class FakeHTTP: IngestHTTP {
        var answer: () throws -> IngestResponse
        var bodies: [Data] = []
        var headers: [[String: String]] = []
        init(_ answer: @escaping () throws -> IngestResponse) { self.answer = answer }
        func post(url: URL, headers: [String: String], body: Data) throws -> IngestResponse {
            self.headers.append(headers); bodies.append(body); return try answer()
        }
    }

    let config = ObsConfig(ingestKey: "oik_k", appId: "app_x", serverURL: URL(string: "https://api.example")!)

    func sender(_ answer: @escaping () throws -> IngestResponse) -> (Sender, DiskQueue, FakeHTTP, FakeClock) {
        let clock = FakeClock()
        let q = DiskQueue(dir: dir, now: { clock() })
        q.add("{\"eventId\":\"a\"}")
        let http = FakeHTTP(answer)
        return (Sender(config: config, queue: q, http: http, now: { clock() }), q, http, clock)
    }

    func testSenderOkRetryAfterAnd401() throws {
        let (ok, q, http, _) = sender { IngestResponse(code: 200, headers: [:]) }
        ok.flush()
        XCTAssertEqual(q.batch().count, 0)
        XCTAssertEqual(http.headers[0]["x-ota-ingest-key"], "oik_k")
        XCTAssertEqual(http.headers[0]["content-encoding"], "gzip")
        XCTAssertEqual(Array(http.bodies[0].prefix(2)), [0x1f, 0x8b])

        let (limited, q2, http2, _) = sender { IngestResponse(code: 429, headers: ["retry-after": "120"]) }
        limited.flush(); limited.flush()
        XCTAssertGreaterThanOrEqual(limited.nextAttemptAt, 1_800_000_000_000 + 120_000)
        XCTAssertEqual(http2.bodies.count, 1)
        XCTAssertEqual(q2.batch().count, 1)

        let (unauth, _, http3, _) = sender { IngestResponse(code: 401, headers: [:]) }
        unauth.flush(); unauth.flush()
        XCTAssertTrue(unauth.stopped)
        XCTAssertEqual(http3.bodies.count, 1)
    }

    func testSenderNetworkErrorBacksOff() {
        let (s, _, _, _) = sender { throw URLError(.notConnectedToInternet) }
        s.flush()
        XCTAssertEqual(s.nextAttemptAt, 1_800_000_000_000 + 30_000)
    }

    func testHangWatchdogAt2sNot1_5s() {
        let clock = FakeClock(); clock.now = 0
        var posted: [() -> Void] = []
        var reports = 0
        let w = HangWatchdog(post: { posted.append($0) }, now: { clock() }, foreground: { true }) { reports += 1 }
        w.check()
        clock.now = 1_500; w.check()
        XCTAssertEqual(reports, 0)
        clock.now = 2_000; w.check()
        XCTAssertEqual(reports, 1)
        posted.forEach { $0() }
    }

    func testSessions() {
        let clock = FakeClock(); clock.now = 0
        var emitted: [SessionInfo] = []
        let s = Sessions(dir: dir, now: { clock() }) { emitted.append($0) }
        s.onActive()
        clock.now = 10_000; s.onBackground()
        clock.now = 41_000; s.checkEnd()
        XCTAssertEqual(emitted.map(\.status), ["ok", "ok"])
        XCTAssertEqual(emitted.last?.seq, 2)
        s.onActive(); s.errored()
        XCTAssertEqual(emitted.last?.status, "errored")
        let next = Sessions(dir: dir, now: { clock() }) { emitted.append($0) }
        next.recoverPrevious()
        XCTAssertEqual(emitted.last?.status, "abnormal")
    }
}
