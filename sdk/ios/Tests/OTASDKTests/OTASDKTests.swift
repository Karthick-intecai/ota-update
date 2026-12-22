import XCTest
@testable import OTASDK

final class OTASDKTests: XCTestCase {
    func testVersionIsZeroForPhase0() {
        XCTAssertEqual(OTASDK.version, "0.0.0")
    }
}
