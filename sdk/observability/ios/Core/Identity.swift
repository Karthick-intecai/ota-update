import Foundation

public struct StaticIdentity: Equatable {
    public var appId: String, platform: String, nativeVersion: String, nativeBuild: String
    public init(appId: String, platform: String, nativeVersion: String, nativeBuild: String) {
        self.appId = appId; self.platform = platform; self.nativeVersion = nativeVersion; self.nativeBuild = nativeBuild
    }
}

public struct JSIdentity: Equatable {
    public var updateId: String?, runtimeVersion: String?, channel: String?
    public init(updateId: String?, runtimeVersion: String?, channel: String?) {
        self.updateId = updateId; self.runtimeVersion = runtimeVersion; self.channel = channel
    }
}

/// Which update a report belongs to: the engine's launch-identity.json when its pid is this
/// process, else what JavaScript set for this pid, else `late`. Each launch leaves a record in
/// `launches/<pid>.json` (newest 5 kept).
public final class Identity {
    private let obsDir: URL, engineDir: URL, base: StaticIdentity, now: () -> Int64
    private var js: [Int32: JSIdentity] = [:]
    private let lock = NSLock()
    private var launches: URL { obsDir.appendingPathComponent("launches") }
    private let fm = FileManager.default

    public init(obsDir: URL, engineDir: URL, base: StaticIdentity, now: @escaping () -> Int64 = Time.nowMs) {
        self.obsDir = obsDir; self.engineDir = engineDir; self.base = base; self.now = now
    }

    private struct Engine { let pid: Int32; let updateId: String?; let runtimeVersion: String?; let channel: String?; let deviceId: String? }

    private func engine() -> Engine? {
        guard let data = try? Data(contentsOf: engineDir.appendingPathComponent("launch-identity.json")),
              let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], let pid = o["pid"] as? Int else { return nil }
        let update = (o["updateId"] as? String)?.nilIfEmpty
        return Engine(pid: Int32(pid), updateId: update, runtimeVersion: o["runtimeVersion"] as? String,
                      channel: o["channel"] as? String, deviceId: o["deviceId"] as? String)
    }

    public func installId() -> String {
        if let d = engine()?.deviceId { return d }
        let f = obsDir.appendingPathComponent("install-id")
        if let s = (try? String(contentsOf: f, encoding: .utf8))?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty { return s }
        let id = UUID().uuidString.lowercased()
        try? fm.createDirectory(at: obsDir, withIntermediateDirectories: true)
        try? Data(id.utf8).write(to: f, options: .atomic)
        return id
    }

    private func make(_ update: String?, _ rv: String?, _ ch: String?, _ source: String) -> EventIdentity {
        EventIdentity(appId: base.appId, platform: base.platform, nativeVersion: base.nativeVersion, nativeBuild: base.nativeBuild,
                      runtimeVersion: rv, updateId: update, channel: ch, installId: installId(), identitySource: source)
    }

    private func resolveLocked(_ pid: Int32) -> EventIdentity {
        if let e = engine(), e.pid == pid { return make(e.updateId, e.runtimeVersion, e.channel, "native") }
        if let j = js[pid] { return make(j.updateId, j.runtimeVersion, j.channel, "js") }
        return make(nil, nil, nil, "late")
    }

    public func resolve(pid: Int32) -> EventIdentity { lock.lock(); defer { lock.unlock() }; return resolveLocked(pid) }

    public func setFromJS(pid: Int32, _ identity: JSIdentity) {
        lock.lock(); defer { lock.unlock() }
        js[pid] = identity
        writeRecord(pid, resolveLocked(pid))
    }

    /// Records this launch; an `ota` breadcrumb when the engine's update changed since the last one.
    public func startLaunch(pid: Int32) -> Breadcrumb? {
        lock.lock(); defer { lock.unlock() }
        let previous = newestRecord()
        let current = resolveLocked(pid)
        writeRecord(pid, current)
        guard let previous, current.identitySource == "native" else { return nil }
        let was = previous.updateId
        if was == current.updateId { return nil }
        return Breadcrumb(timestamp: Time.iso(now()), category: "ota",
                          message: "launched \(current.updateId ?? "embedded") (was \(was ?? "embedded"))")
    }

    /// The identity process `pid` recorded (an earlier launch), or `unknown`.
    private func record(_ pid: Int32) -> EventIdentity? {
        guard let data = try? Data(contentsOf: launches.appendingPathComponent("\(pid).json")) else { return nil }
        return try? JSONDecoder().decode(EventIdentity.self, from: data)
    }

    /// Rewrites `pid`'s launch record once the engine's launch file names it (the engine writes it
    /// after crash reporting started). True when the record changed.
    public func refresh(pid: Int32) -> Bool {
        lock.lock(); defer { lock.unlock() }
        if record(pid)?.identitySource == "native" { return false }
        let current = resolveLocked(pid)
        guard current.identitySource == "native" else { return false }
        writeRecord(pid, current)
        return true
    }

    /// The identity recorded by process `pid` (an earlier launch). A record from before the engine
    /// named the launch falls back to the engine's file when that still names `pid`; else `unknown`.
    public func forPid(_ pid: Int32) -> EventIdentity {
        lock.lock(); defer { lock.unlock() }
        let r = record(pid)
        if r == nil || !["native", "js"].contains(r!.identitySource), let e = engine(), e.pid == pid {
            return make(e.updateId, e.runtimeVersion, e.channel, "native")
        }
        guard let r else { return make(nil, nil, nil, "unknown") }
        return make(r.updateId, r.runtimeVersion, r.channel, r.identitySource)
    }

    private func newestRecord() -> EventIdentity? {
        let files = ((try? fm.contentsOfDirectory(at: launches, includingPropertiesForKeys: [.contentModificationDateKey])) ?? [])
            .filter { $0.pathExtension == "json" }
        let newest = files.max { a, b in
            let da = (try? a.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
            let db = (try? b.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
            return da < db
        }
        return newest.flatMap { try? Data(contentsOf: $0) }.flatMap { try? JSONDecoder().decode(EventIdentity.self, from: $0) }
    }

    private func writeRecord(_ pid: Int32, _ id: EventIdentity) {
        try? fm.createDirectory(at: launches, withIntermediateDirectories: true)
        guard let data = try? JSONEncoder().encode(id) else { return }
        try? data.write(to: launches.appendingPathComponent("\(pid).json"), options: .atomic)
        let files = ((try? fm.contentsOfDirectory(at: launches, includingPropertiesForKeys: [.contentModificationDateKey])) ?? [])
        let sorted = files.sorted {
            ((try? $0.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast) >
                ((try? $1.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast)
        }
        sorted.dropFirst(5).forEach { try? fm.removeItem(at: $0) }
    }
}
