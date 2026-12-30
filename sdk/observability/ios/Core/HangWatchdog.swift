import Foundation

/// A ping is posted to the main queue; if it hasn't run 2 s later while the app is in the
/// foreground, that's one non-fatal `hang` report. `check()` runs every 0.5 s on a background queue.
public final class HangWatchdog {
    private let post: (@escaping () -> Void) -> Void
    private let now: () -> Int64
    private let foreground: () -> Bool
    private let thresholdMs: Int64
    private let report: () -> Void
    private var pendingSince: Int64?
    private var reported = false
    private let lock = NSLock()

    public init(post: @escaping (@escaping () -> Void) -> Void, now: @escaping () -> Int64, foreground: @escaping () -> Bool,
                thresholdMs: Int64 = 2_000, report: @escaping () -> Void) {
        self.post = post; self.now = now; self.foreground = foreground; self.thresholdMs = thresholdMs; self.report = report
    }

    public func check() {
        lock.lock()
        guard let since = pendingSince else {
            if foreground() {
                pendingSince = now(); reported = false
                lock.unlock()
                post { [weak self] in self?.lock.lock(); self?.pendingSince = nil; self?.lock.unlock() }
            } else { lock.unlock() }
            return
        }
        let fire = !reported && now() - since >= thresholdMs && foreground()
        if fire { reported = true }
        lock.unlock()
        if fire { report() }
    }
}
