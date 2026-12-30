import Foundation

/// One session per stretch of use: starts when the app becomes active, ends 30 s after it goes to
/// the background. A session left open in the foreground by a process that died without a crash
/// report is `abnormal` on the next launch.
public final class Sessions {
    private struct Open: Codable { var id: String; var seq: Int; var status: String; var startedAt: Int64; var errors: Int; var pausedAt: Int64? }
    private let file: URL, now: () -> Int64, endAfterMs: Int64, emit: (SessionInfo) -> Void
    private var open: Open?
    private let lock = NSLock()

    public init(dir: URL, now: @escaping () -> Int64 = Time.nowMs, endAfterMs: Int64 = 30_000, emit: @escaping (SessionInfo) -> Void) {
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        file = dir.appendingPathComponent("session.json"); self.now = now; self.endAfterMs = endAfterMs; self.emit = emit
    }

    private func save(_ s: Open?) {
        open = s
        if let s, let d = try? JSONEncoder().encode(s) { try? d.write(to: file, options: .atomic) } else { try? FileManager.default.removeItem(at: file) }
    }
    private func send(_ s: Open, end: Int64? = nil) {
        emit(SessionInfo(sessionId: s.id, seq: s.seq, status: s.status, startedAt: Time.iso(s.startedAt),
                         durationMs: max(0, (end ?? now()) - s.startedAt), errors: s.errors))
    }

    public func onActive() {
        lock.lock(); defer { lock.unlock() }
        if var s = open { if s.pausedAt != nil { s.pausedAt = nil; save(s) }; return }
        let s = Open(id: UUID().uuidString.lowercased(), seq: 1, status: "ok", startedAt: now(), errors: 0, pausedAt: nil)
        save(s); send(s)
    }

    public func onBackground() {
        lock.lock(); defer { lock.unlock() }
        if var s = open { s.pausedAt = now(); save(s) }
    }

    public func checkEnd() {
        lock.lock(); defer { lock.unlock() }
        guard var s = open, let paused = s.pausedAt, now() - paused >= endAfterMs else { return }
        s.seq += 1; send(s, end: paused); save(nil)
    }

    public func errored() {
        lock.lock(); defer { lock.unlock() }
        guard var s = open else { return }
        s.seq += 1; s.errors += 1; if s.status == "ok" { s.status = "errored" }
        save(s); send(s)
    }

    public func crashed() {
        lock.lock(); defer { lock.unlock() }
        guard var s = open else { return }
        s.seq += 1; s.status = "crashed"; send(s); save(nil)
    }

    /// At launch: a session left open by the previous process ends: `crashed` when a crash report
    /// from it was found, `ok` if it was in the background, else `abnormal`.
    public func recoverPrevious(crashed: Bool = false) {
        lock.lock(); defer { lock.unlock() }
        guard let d = try? Data(contentsOf: file), var s = try? JSONDecoder().decode(Open.self, from: d) else { return }
        s.seq += 1
        if crashed { s.status = "crashed"; send(s, end: s.pausedAt ?? s.startedAt) } else if let p = s.pausedAt { send(s, end: p) } else { s.status = "abnormal"; send(s, end: s.startedAt) }
        try? FileManager.default.removeItem(at: file); open = nil
    }
}
