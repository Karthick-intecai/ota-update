import Foundation

/// The last 100 steps before a report, oldest first. Thread-safe.
public final class Breadcrumbs {
    private let max: Int
    private var items: [Breadcrumb] = []
    private let lock = NSLock()
    public init(max: Int = 100) { self.max = max }
    public func add(_ b: Breadcrumb) {
        lock.lock(); defer { lock.unlock() }
        items.append(b)
        if items.count > max { items.removeFirst(items.count - max) }
    }
    public func snapshot() -> [Breadcrumb] { lock.lock(); defer { lock.unlock() }; return items }
}
