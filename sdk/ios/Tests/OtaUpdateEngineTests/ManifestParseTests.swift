import XCTest
@testable import OtaUpdateEngine

final class ManifestParseTests: XCTestCase {
    private func cases(_ key: String) throws -> [[String: Any]] {
        try Vectors.json("unsafe-manifests-native-v1.json")[key] as! [[String: Any]]
    }

    func testAcceptsTheValidCases() throws {
        for c in try cases("accept") {
            let json = try JSONSerialization.data(withJSONObject: c["manifest"]!)
            let m = try Manifest.parse(json)
            XCTAssertEqual(m.id, (c["manifest"] as! [String: Any])["id"] as? String, c["name"] as! String)
        }
    }

    func testRejectsUnsafeIdsAndPaths() throws {
        for c in try cases("reject") {
            let json = try JSONSerialization.data(withJSONObject: c["manifest"]!)
            XCTAssertThrowsError(try Manifest.parse(json), "accepted: \(c["name"] as! String)")
        }
    }
}
