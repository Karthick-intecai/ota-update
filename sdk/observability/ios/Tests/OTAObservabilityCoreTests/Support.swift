import Foundation
import XCTest
@testable import OTAObservabilityCore

/// sdk/test-vectors/observability (test-only path; OTA_VECTORS overrides it).
enum Vectors {
    static let dir: URL = {
        if let env = ProcessInfo.processInfo.environment["OTA_VECTORS"] { return URL(fileURLWithPath: env).appendingPathComponent("observability") }
        return URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../test-vectors/observability").standardized
    }()
    static func json(_ name: String) -> [String: Any] {
        let data = try! Data(contentsOf: dir.appendingPathComponent(name))
        return try! JSONSerialization.jsonObject(with: data) as! [String: Any]
    }
    static func firstEvent(_ name: String) -> [String: Any] { (json(name)["events"] as! [[String: Any]])[0] }
}

final class FakeClock {
    var now: Int64 = 1_800_000_000_000
    func callAsFunction() -> Int64 { now }
}

func assertSameJSON(_ expected: [String: Any], _ actual: [String: Any], file: StaticString = #filePath, line: UInt = #line) {
    XCTAssertEqual(NSDictionary(dictionary: expected), NSDictionary(dictionary: actual), file: file, line: line)
}

func tempDir() -> URL {
    let d = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try! FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
    return d
}
