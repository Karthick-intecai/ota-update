import XCTest
@testable import OtaUpdateEngine

final class FaultPointsTests: XCTestCase {
    func testAnArmedPointFiresOnceConsumingItRemovesTheArmFile() throws {
        let dir = tempDir()
        let f = dir.appendingPathComponent("fault-point")
        try Data("AFTER_DOWNLOAD".utf8).write(to: f)
        XCTAssertTrue(FaultPoints.consumeIfArmed(dir, "AFTER_DOWNLOAD"))
        XCTAssertFalse(FileManager.default.fileExists(atPath: f.path))
        XCTAssertFalse(FaultPoints.consumeIfArmed(dir, "AFTER_DOWNLOAD"))
    }

    func testADifferentPointLeavesTheArmInPlace() throws {
        let dir = tempDir()
        let f = dir.appendingPathComponent("fault-point")
        try Data("BEFORE_HEALTHY".utf8).write(to: f)
        XCTAssertFalse(FaultPoints.consumeIfArmed(dir, "AFTER_DOWNLOAD"))
        XCTAssertEqual(try String(contentsOf: f, encoding: .utf8), "BEFORE_HEALTHY")
    }

    func testNothingArmedMeansNothingFires() {
        XCTAssertFalse(FaultPoints.consumeIfArmed(tempDir(), "AFTER_DOWNLOAD"))
    }
}
