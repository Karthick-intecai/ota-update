import Foundation

/// Runs `decide` once; every later `get()` returns the first answer (one launch attempt per process).
final class LaunchOnce {
    private let decide: () -> URL?
    private let lock = NSLock()
    private var done = false
    private var url: URL?

    init(_ decide: @escaping () -> URL?) { self.decide = decide }

    func get() -> URL? {
        lock.lock(); defer { lock.unlock() }
        if !done {
            url = decide()
            done = true
        }
        return url
    }
}
