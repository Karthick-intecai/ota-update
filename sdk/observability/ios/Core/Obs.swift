import Foundation

/// The running reporter.
public final class ObsCore {
    public let config: ObsConfig, queue: DiskQueue, breadcrumbs: Breadcrumbs, identity: Identity, sender: Sender
    public let device: DeviceInfo?, sessions: Sessions?
    public init(config: ObsConfig, queue: DiskQueue, breadcrumbs: Breadcrumbs, identity: Identity, sender: Sender,
                device: DeviceInfo? = nil, sessions: Sessions? = nil) {
        self.config = config; self.queue = queue; self.breadcrumbs = breadcrumbs; self.identity = identity; self.sender = sender
        self.device = device; self.sessions = sessions
    }
}

/// Entry point for the crash reporter and the React Native bridge. Not started (no ingest key):
/// every call does nothing.
public enum Obs {
    private static let lock = NSLock()
    private static var _core: ObsCore?
    public static var core: ObsCore? { lock.lock(); defer { lock.unlock() }; return _core }
    public static func install(_ c: ObsCore) { lock.lock(); _core = c; lock.unlock() }

    /// Builds the reporter when it isn't built yet (CrashReporter builds it on its background queue);
    /// the JavaScript entry points call it, so errors and the Expo identity from before then are kept.
    public static var ensureCore: (() -> Void)?

    private static func coreOrBuild() -> ObsCore? {
        if let c = core { return c }
        ensureCore?()
        return core
    }

    /// Scrubs and stores `event` synchronously. Never throws.
    @discardableResult
    public static func capture(_ event: Event) -> Bool {
        guard let c = core, let data = try? JSONSerialization.data(withJSONObject: Limits.fit(Scrubber.scrub(event.toJSON()))),
              let json = String(data: data, encoding: .utf8) else { return false }
        c.queue.add(json)
        return true
    }

    public static func breadcrumb(_ b: Breadcrumb) { core?.breadcrumbs.add(b) }

    /// Test-only: back to "not started".
    static func uninstallForTests() {
        ensureCore = nil; onJSFatal = nil
        lock.lock(); _core = nil; lock.unlock()
    }

    static func object(_ json: String) -> [String: Any]? {
        (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any]
    }

    /// A JavaScript error or message from the React Native bridge: identity, device and breadcrumbs
    /// are added here, then it's scrubbed and stored synchronously. Fatal also ends the session as
    /// crashed. Bad JSON is ignored. Never throws.
    /// Called after a fatal JS error is stored (CrashReporter marks the KSCrash report, so React
    /// Native's native copy of the same error is dropped on the next launch).
    public static var onJSFatal: (() -> Void)?

    @discardableResult
    public static func captureJS(_ json: String, fatal: Bool) -> Bool {
        guard let c = coreOrBuild(), var event = object(json) else { return false }
        if fatal { onJSFatal?() }
        event["identity"] = c.identity.resolve(pid: ProcessInfo.processInfo.processIdentifier).toJSON()
        if let d = c.device { event["device"] = ["model": d.model, "osVersion": d.osVersion, "arch": d.arch] }
        event["breadcrumbs"] = c.breadcrumbs.snapshot().map { $0.toJSON() }
        guard let data = try? JSONSerialization.data(withJSONObject: Limits.fit(Scrubber.scrub(event))),
              let out = String(data: data, encoding: .utf8) else { return false }
        c.queue.add(out)
        if fatal { c.sessions?.crashed() } else { c.sessions?.errored() }
        return true
    }

    /// `{ timestamp, category, message, data? }` from JavaScript. Bad JSON is ignored.
    public static func addJSBreadcrumb(_ json: String) {
        guard let o = object(json), let t = o["timestamp"] as? String, let c = o["category"] as? String,
              let m = o["message"] as? String else { return }
        breadcrumb(Breadcrumb(timestamp: t, category: c, message: m, data: o["data"] as? [String: Any]))
    }

    /// `{ updateId, runtimeVersion, channel }` from JavaScript (Expo: expo-updates).
    public static func setJSIdentity(_ json: String) {
        guard let c = coreOrBuild(), let o = object(json) else { return }
        func s(_ k: String) -> String? { (o[k] as? String)?.nilIfEmpty }
        let pid = ProcessInfo.processInfo.processIdentifier
        c.identity.setFromJS(pid: pid, JSIdentity(updateId: s("updateId"), runtimeVersion: s("runtimeVersion"), channel: s("channel")))
        CrashReporter.updateUserInfo(c.identity.resolve(pid: pid))
    }
}
