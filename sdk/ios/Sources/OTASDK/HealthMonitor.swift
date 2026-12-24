import Foundation

/// Health rule (spec): an update is healthy 10 s after its **bundle starts** with no fatal error recorded.
/// The clock starts at `bundleStarted()` (called from JS), not at process start, so a bundle that loads slowly
/// or never runs can't be marked healthy before it has had the chance to crash.
final class HealthMonitor {
    private let schedule: (TimeInterval, @escaping () -> Void) -> Void
    private let markHealthy: () -> Void
    private let after: TimeInterval
    private let lock = NSLock()
    private var started = false
    private var failed = false

    init(schedule: @escaping (TimeInterval, @escaping () -> Void) -> Void, markHealthy: @escaping () -> Void,
         after: TimeInterval = 10) {
        self.schedule = schedule
        self.markHealthy = markHealthy
        self.after = after
    }

    func bundleStarted() {
        lock.lock()
        if started { lock.unlock(); return }
        started = true
        lock.unlock()
        schedule(after) { [self] in
            lock.lock(); let f = failed; lock.unlock()
            if !f { markHealthy() }
        }
    }

    func failureRecorded() {
        lock.lock(); failed = true; lock.unlock()
    }
}
