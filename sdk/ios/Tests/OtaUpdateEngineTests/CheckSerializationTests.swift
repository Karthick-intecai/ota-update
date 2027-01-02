import XCTest
@testable import OtaUpdateEngine

final class CheckSerializationTests: XCTestCase {
    /// Answers "nothing new" slowly and records how many requests were in flight at once.
    final class SlowFetcher: HTTPFetcher {
        static let lock = NSLock()
        static var active = 0
        static var maxActive = 0

        func get(_ url: URL, headers: [String: String]) throws -> (status: Int, headers: [String: String], body: Data) {
            Self.lock.lock(); Self.active += 1; Self.maxActive = max(Self.maxActive, Self.active); Self.lock.unlock()
            Thread.sleep(forTimeInterval: 0.3)
            Self.lock.lock(); Self.active -= 1; Self.lock.unlock()
            return (204, [:], Data())
        }

        func stream(_ url: URL, headers: [String: String], into file: URL,
                    decide: @escaping (Int, [String: String]) throws -> Bool) throws -> Int {
            throw URLError(.unsupportedURL)
        }
    }

    func testTwoChecksStartedTogetherNeverOverlap() {
        // The launch check and the bridge's checkForUpdate() use separate checker instances.
        let dir = tempDir()
        let config = OTAConfig(serverURL: URL(string: "http://stub.local")!, appId: "app_test", runtimeVersion: "1.0.0",
                               publicKey: TestSigner.publicKey)
        let group = DispatchGroup()
        for _ in 0..<2 {
            DispatchQueue.global().async(group: group) {
                let f = SlowFetcher()
                _ = UpdateChecker(config: config, store: StateStore(otaDir: dir),
                                  downloader: UpdateDownloader(fetcher: f, otaDir: dir), fetcher: f)
                    .checkAndInstall(runningId: nil)
            }
        }
        group.wait()
        XCTAssertEqual(SlowFetcher.maxActive, 1)
    }
}
