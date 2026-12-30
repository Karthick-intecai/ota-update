import Foundation

/// Reports waiting to be sent, one file each, named `<millis>-<uuid>.json` (sorted = oldest first).
/// Keeps at most `maxBytes` and nothing older than `maxAgeMs`; the oldest go first.
public final class DiskQueue {
    public struct Entry { public let file: URL; public let json: String }
    private let dir: URL
    private let maxBytes: Int64
    private let maxAgeMs: Int64
    private let now: () -> Int64
    private let lock = NSLock()
    private let fm = FileManager.default

    public init(dir: URL, maxBytes: Int64 = 10 * 1024 * 1024, maxAgeMs: Int64 = 72 * 3600 * 1000, now: @escaping () -> Int64 = Time.nowMs) {
        self.dir = dir; self.maxBytes = maxBytes; self.maxAgeMs = maxAgeMs; self.now = now
    }

    private func files() -> [URL] {
        ((try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.fileSizeKey])) ?? [])
            .filter { $0.pathExtension == "json" }.sorted { $0.lastPathComponent < $1.lastPathComponent }
    }
    private func size(_ f: URL) -> Int64 { Int64((try? f.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0) }
    private func time(_ f: URL) -> Int64 { Int64(f.lastPathComponent.split(separator: "-").first ?? "") ?? 0 }

    /// Stores one report synchronously. Never throws.
    public func add(_ json: String) {
        lock.lock(); defer { lock.unlock() }
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
        let name = String(format: "%015lld", now()) + "-\(UUID().uuidString).json"
        try? Data(json.utf8).write(to: dir.appendingPathComponent(name), options: .atomic)
        trimLocked()
    }

    private func trimLocked() {
        let cutoff = now() - maxAgeMs
        var kept: [URL] = []
        for f in files() {
            if time(f) < cutoff { try? fm.removeItem(at: f) } else { kept.append(f) }
        }
        var total = kept.reduce(Int64(0)) { $0 + size($1) }
        while total > maxBytes, !kept.isEmpty {
            let f = kept.removeFirst()
            total -= size(f)
            try? fm.removeItem(at: f)
        }
    }

    public func batch(max: Int = 100) -> [Entry] {
        lock.lock(); defer { lock.unlock() }
        trimLocked()
        return files().prefix(max).compactMap { f in
            (try? String(contentsOf: f, encoding: .utf8)).map { Entry(file: f, json: $0) }
        }
    }

    public func remove(_ entries: [Entry]) {
        lock.lock(); defer { lock.unlock() }
        entries.forEach { try? fm.removeItem(at: $0.file) }
    }
}
