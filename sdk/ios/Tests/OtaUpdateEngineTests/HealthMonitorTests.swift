import XCTest
@testable import OtaUpdateEngine

final class HealthMonitorTests: XCTestCase {
    var scheduled: [(TimeInterval, () -> Void)] = []
    var marked = 0
    lazy var monitor = HealthMonitor(schedule: { [unowned self] in self.scheduled.append(($0, $1)) },
                                     markHealthy: { [unowned self] in self.marked += 1 })

    func testNothingIsScheduledUntilTheBundleStarts() {
        _ = monitor
        XCTAssertTrue(scheduled.isEmpty)
        XCTAssertEqual(marked, 0)
    }

    func testHealthyTenSecondsAfterTheBundleStartsWithNoFailure() {
        monitor.bundleStarted()
        XCTAssertEqual(scheduled.map { $0.0 }, [10])
        scheduled[0].1()
        XCTAssertEqual(marked, 1)
    }

    func testAFailureBeforeTheDeadlinePreventsMarkingHealthy() {
        monitor.bundleStarted()
        monitor.failureRecorded()
        scheduled[0].1()
        XCTAssertEqual(marked, 0)
    }

    func testBundleStartedTwiceSchedulesOnce() {
        monitor.bundleStarted()
        monitor.bundleStarted()
        XCTAssertEqual(scheduled.count, 1)
    }
}
