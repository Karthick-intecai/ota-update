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

    /// Scrubs and stores `event` synchronously. Never throws.
    @discardableResult
    public static func capture(_ event: Event) -> Bool {
        guard let c = core, let data = try? JSONSerialization.data(withJSONObject: Scrubber.scrub(event.toJSON())),
              let json = String(data: data, encoding: .utf8) else { return false }
        c.queue.add(json)
        return true
    }

    public static func breadcrumb(_ b: Breadcrumb) { core?.breadcrumbs.add(b) }
}
