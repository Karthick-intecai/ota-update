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

    // Review finding 1: a batch too big for the server is split, never deleted.
    func testSenderTooLargeHalvesTheBatchAndKeepsIt() {
        let clock = FakeClock()
        let q = DiskQueue(dir: dir, now: { clock() })
        for i in 0..<8 { q.add("{\"eventId\":\"e\(i)\"}") }
        var calls = 0
        let http = FakeHTTP { calls += 1; return IngestResponse(code: calls == 1 ? 413 : 200, headers: [:]) }
        let s = Sender(config: config, queue: q, http: http, now: { clock() })
        s.flush()
        XCTAssertEqual(q.batch().count, 8)
        s.flush()
        XCTAssertEqual(q.batch().count, 4)
    }

    func testSenderSingleReportTooLargeIsDropped() {
        let (s, q, _, _) = sender { IngestResponse(code: 413, headers: [:]) }
        s.flush()
        XCTAssertEqual(q.batch().count, 0)
    }

    func testSenderBatchesAreCutByBytes() {
        let clock = FakeClock()
        let q = DiskQueue(dir: dir, now: { clock() })
        let big = String(repeating: "x", count: 600_000)
        for i in 0..<5 { q.add("{\"eventId\":\"e\(i)\",\"message\":\"\(big)\"}") }
        let s = Sender(config: config, queue: q, http: FakeHTTP { IngestResponse(code: 200, headers: [:]) }, now: { clock() })
        s.flush()
        XCTAssertGreaterThanOrEqual(q.batch().count, 2)
        XCTAssertLessThanOrEqual(q.batch().count, 4)
    }

    // Review finding 1: every report fits the server's per-field limits and 200 KB.
    private func frames(_ n: Int) -> [[String: Any]] { (0..<n).map { ["function": "f\($0)", "file": "F.swift"] } }

    func testLimitsCutLongStrings() {
        let e: [String: Any] = [
            "exception": ["type": String(repeating: "T", count: 900), "value": String(repeating: "v", count: 9000)],
            "message": String(repeating: "m", count: 20_000),
            "jsStack": String(repeating: "s", count: 150_000),
            "tags": ["k": String(repeating: "t", count: 3000), "n": 5],
        ]
        let f = Limits.fit(e)
        let ex = f["exception"] as! [String: Any]
        XCTAssertEqual((ex["type"] as! String).count, 500)
        XCTAssertEqual((ex["value"] as! String).count, 5000)
        XCTAssertEqual((f["message"] as! String).count, 10_000)
        XCTAssertEqual((f["jsStack"] as! String).count, 100_000)
        let tags = f["tags"] as! [String: Any]
        XCTAssertEqual((tags["k"] as! String).count, 1000)
        XCTAssertEqual(tags["n"] as? String, "5")
    }

    func testLimitsKeepTheNewest100Breadcrumbs() {
        var crumbs: [[String: Any]] = (0..<150).map { ["category": "c", "message": "crumb \($0)"] }
        crumbs.append(["category": "c", "message": String(repeating: "b", count: 3000)])
        let kept = Limits.fit(["breadcrumbs": crumbs])["breadcrumbs"] as! [[String: Any]]
        XCTAssertEqual(kept.count, 100)
        XCTAssertEqual(kept[0]["message"] as? String, "crumb 51")
        XCTAssertEqual((kept[99]["message"] as! String).count, 2000)
    }

    func testLimitsKeepTheCrashingThreadWhole() {
        let threads: [[String: Any]] = (0..<300).map { ["id": "\($0)", "crashed": $0 == 250, "frames": frames(900)] }
        let kept = Limits.fit(["threads": threads])["threads"] as! [[String: Any]]
        XCTAssertLessThanOrEqual(kept.count, 200)
        XCTAssertEqual(kept[0]["id"] as? String, "250")
        XCTAssertEqual((kept[0]["frames"] as! [Any]).count, 500)
        XCTAssertLessThanOrEqual((kept[1]["frames"] as! [Any]).count, 100)
    }

    func testLimitsCutAHugeReportUnder200Kb() throws {
        let threads: [[String: Any]] = (0..<200).map { ["id": "\($0)", "crashed": $0 == 0, "frames": frames(100)] }
        let images: [[String: Any]] = (0..<2000).map { ["name": "/usr/lib/libx\($0).dylib", "uuid": "u", "loadAddress": "0x1"] }
        let f = Limits.fit(["threads": threads, "images": images, "jsStack": String(repeating: "s", count: 90_000)])
        XCTAssertLessThanOrEqual(try JSONSerialization.data(withJSONObject: f).count, 200_000)
        XCTAssertEqual((f["threads"] as! [[String: Any]])[0]["id"] as? String, "0")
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
