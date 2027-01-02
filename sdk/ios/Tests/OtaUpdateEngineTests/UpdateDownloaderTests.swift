import XCTest
@testable import OtaUpdateEngine

final class UpdateDownloaderTests: XCTestCase {
    var dir: URL!
    let bundle = Data((0..<1000).map { UInt8($0 % 251) })
    let logo = Data("png-bytes".utf8)
    var payload: Data!
    var manifest: Manifest!

    override func setUpWithError() throws {
        StubProtocol.reset()
        dir = tempDir()
        payload = TestSigner.manifestJson(id: "u1", createdAt: "2026-12-01T00:00:00.000Z",
                                          files: [("main.jsbundle", bundle), ("assets/logo.png", logo)])
        manifest = try Manifest.parse(payload)
    }

    var downloader: UpdateDownloader { UpdateDownloader(fetcher: URLSessionFetcher(configuration: StubProtocol.config()), otaDir: dir) }
    func url(_ f: ManifestFile) -> URL { URL(string: "http://stub.local/a/\(f.path)")! }
    func file(_ rel: String) -> URL { dir.appendingPathComponent(rel) }

    func testDownloadsAndVerifiesAllFiles() throws {
        StubProtocol.enqueue(.init(body: bundle))
        StubProtocol.enqueue(.init(body: logo))
        let out = try downloader.download(manifest, manifestBytes: payload, assetURL: url)
        XCTAssertEqual(out.standardizedFileURL, file("updates/u1").standardizedFileURL)
        XCTAssertEqual(try Data(contentsOf: file("updates/u1/main.jsbundle")), bundle)
        XCTAssertEqual(try Data(contentsOf: file("updates/u1/assets/logo.png")), logo)
        XCTAssertEqual(try Data(contentsOf: file("updates/u1/manifest.json")), payload)
        XCTAssertFalse(FileManager.default.fileExists(atPath: file("downloads/u1").path))
    }

    func testResumesPartialFileWithRange() throws {
        try FileManager.default.createDirectory(at: file("downloads/u1"), withIntermediateDirectories: true)
        try bundle.prefix(400).write(to: file("downloads/u1/main.jsbundle"))
        StubProtocol.enqueue(.init(status: 206, headers: ["Content-Range": "bytes 400-999/1000"], body: bundle.suffix(from: 400)))
        StubProtocol.enqueue(.init(body: logo))
        _ = try downloader.download(manifest, manifestBytes: payload, assetURL: url)
        XCTAssertEqual(StubProtocol.requests[0].value(forHTTPHeaderField: "Range"), "bytes=400-")
        XCTAssertEqual(try Data(contentsOf: file("updates/u1/main.jsbundle")), bundle)
    }

    func testServerIgnoringRangeRestartsAndFinalFileIsCorrect() throws {
        try FileManager.default.createDirectory(at: file("downloads/u1"), withIntermediateDirectories: true)
        try bundle.prefix(400).write(to: file("downloads/u1/main.jsbundle"))
        StubProtocol.enqueue(.init(status: 200, body: bundle))
        StubProtocol.enqueue(.init(body: logo))
        _ = try downloader.download(manifest, manifestBytes: payload, assetURL: url)
        XCTAssertEqual(try Data(contentsOf: file("updates/u1/main.jsbundle")), bundle)
    }

    func testHashMismatchDeletesTheFileAndThrows() {
        var bad = bundle
        bad[0] = 9
        StubProtocol.enqueue(.init(body: bad))
        StubProtocol.enqueue(.init(body: logo))
        XCTAssertThrowsError(try downloader.download(manifest, manifestBytes: payload, assetURL: url)) {
            XCTAssertTrue($0 is HashMismatchError)
        }
        XCTAssertFalse(FileManager.default.fileExists(atPath: file("downloads/u1/main.jsbundle").path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: file("updates/u1").path))
    }

    func testTruncatedBodyThrowsKeepsPartialAndNothingReachesUpdates() throws {
        // Real bundle sizes (~1.5 MB); URLSession holds back tiny bodies, so use a realistic size.
        let big = Data((0..<600_000).map { UInt8($0 % 253) })
        let p = TestSigner.manifestJson(id: "u1", createdAt: "2026-12-01T00:00:00.000Z", files: [("main.jsbundle", big)])
        let m = try Manifest.parse(p)
        let server = try MiniHTTPServer(body: big, sendBytes: 300_000)
        defer { server.stop() }
        let real = UpdateDownloader(fetcher: URLSessionFetcher(), otaDir: dir)
        XCTAssertThrowsError(try real.download(m, manifestBytes: p) { _ in server.baseURL.appendingPathComponent("x") })
        XCTAssertFalse(FileManager.default.fileExists(atPath: file("updates/u1").path))
        let partial = (try? Data(contentsOf: file("downloads/u1/main.jsbundle")))?.count ?? 0
        XCTAssertGreaterThan(partial, 0, "partial bytes are kept on disk so the next attempt can resume")
        XCTAssertLessThanOrEqual(partial, 300_000)
    }

    func testFailureMidDownloadLeavesExistingUpdatesUntouched() throws {
        try FileManager.default.createDirectory(at: file("updates/u0"), withIntermediateDirectories: true)
        try Data("old".utf8).write(to: file("updates/u0/main.jsbundle"))
        StubProtocol.enqueue(.init(status: 500))
        XCTAssertThrowsError(try downloader.download(manifest, manifestBytes: payload, assetURL: url))
        XCTAssertEqual(try String(contentsOf: file("updates/u0/main.jsbundle"), encoding: .utf8), "old")
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: file("updates").path), ["u0"])
    }
}
