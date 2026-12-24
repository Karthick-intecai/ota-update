import Foundation

public enum CheckResult: Equatable {
    case noUpdate
    case installed(String)
    case rolledBack
    case rejected(String)
    case failed(String)
}

/// Asks the server for the latest update and installs it. State changes happen under `lock`.
final class UpdateChecker {
    private let config: OTAConfig
    private let store: StateStore
    private let downloader: UpdateDownloader
    private let fetcher: HTTPFetcher
    private let lock: NSLock

    init(config: OTAConfig, store: StateStore, downloader: UpdateDownloader, fetcher: HTTPFetcher,
         lock: NSLock = NSLock()) {
        self.config = config
        self.store = store
        self.downloader = downloader
        self.fetcher = fetcher
        self.lock = lock
    }

    private func url(_ path: String, _ items: [String: String]) -> URL {
        var c = URLComponents(url: config.serverURL.appendingPathComponent(path), resolvingAgainstBaseURL: false)!
        c.queryItems = items.sorted { $0.key < $1.key }.map { URLQueryItem(name: $0.key, value: $0.value) }
        // Keep the documented parameter order for readability in server logs.
        let order = ["platform", "runtimeVersion", "currentUpdateId", "updateId", "path"]
        c.queryItems?.sort { (order.firstIndex(of: $0.name) ?? 99) < (order.firstIndex(of: $1.name) ?? 99) }
        return c.url!
    }

    /// Shared by every checker: the launch check and checkForUpdate() create separate instances.
    private static let checkLock = NSLock()

    /// One check at a time per process: concurrent checks would share downloads/ and updates/<id>.
    func checkAndInstall(runningId: String?) -> CheckResult {
        Self.checkLock.lock(); defer { Self.checkLock.unlock() }
        do { return try check(runningId) } catch { return .failed(String(describing: error)) }
    }

    private func check(_ runningId: String?) throws -> CheckResult {
        let r = try fetcher.get(url("api/manifest", ["platform": config.platform, "runtimeVersion": config.runtimeVersion,
                                                     "currentUpdateId": runningId ?? ""]), headers: [:])
        if r.status == 204 { return .noUpdate }
        guard r.status == 200 else { return .failed("HTTP \(r.status)") }
        guard let env = (try? JSONSerialization.jsonObject(with: r.body)) as? [String: Any],
              let p = env["payload"] as? String, let s = env["signature"] as? String,
              let payload = Data(base64Encoded: p), let signature = Data(base64Encoded: s)
        else { return .failed("malformed envelope") }
        let verified: Verified
        do {
            verified = try ManifestVerifier.verify(payload: payload, signature: signature, publicKey: config.publicKey,
                                                   platform: config.platform, runtimeVersion: config.runtimeVersion)
        } catch { return .rejected(String(describing: error)) }
        switch verified {
        case .rollBackToEmbedded(let createdAt): return try applyRollback(createdAt)
        case .update(let m): return try install(m, payload, runningId: runningId)
        }
    }

    private func applyRollback(_ createdAt: Int64) throws -> CheckResult {
        lock.lock(); defer { lock.unlock() }
        var s = store.read()
        if let r = s.rolledBackAtMillis, createdAt <= r { return .noUpdate }
        s.current = nil; s.lastGood = nil; s.pending = nil; s.rolledBackAtMillis = createdAt
        try store.write(s)
        return .rolledBack
    }

    private func install(_ m: Manifest, _ payload: Data, runningId: String?) throws -> CheckResult {
        let s = store.read()
        let currentCreated = s.current.flatMap { readInstalledManifest($0)?.createdAtMillis }
        if s.badIds.contains(m.id) || m.id == s.current
            || (currentCreated.map { m.createdAtMillis <= $0 } ?? false)
            || (s.rolledBackAtMillis.map { m.createdAtMillis <= $0 } ?? false) {
            return .noUpdate
        }
        do {
            _ = try downloader.download(m, manifestBytes: payload) { f in
                url("api/assets", ["runtimeVersion": m.runtimeVersion, "updateId": m.id,
                                   "platform": config.platform, "path": f.path])
            }
        } catch let e as HashMismatchError {
            try? FileManager.default.removeItem(at: store.otaDir.appendingPathComponent("downloads/\(m.id)"))
            return .rejected(e.description)
        }
        FaultPoints.hit(FaultPoints.afterRenameBeforeState)
        lock.lock(); defer { lock.unlock() }
        var now = store.read()
        now.current = m.id
        try store.write(now)
        FaultPoints.hit(FaultPoints.afterStateWrite)
        // Never delete the folder this process is running from (it may still be pending, not lastGood).
        cleanup(keep: Set([m.id] + [now.lastGood, runningId].compactMap { $0 }))
        return .installed(m.id)
    }

    private func readInstalledManifest(_ id: String) -> Manifest? {
        guard let d = try? Data(contentsOf: store.otaDir.appendingPathComponent("updates/\(id)/manifest.json")) else { return nil }
        return try? Manifest.parse(d)
    }

    private func cleanup(keep: Set<String>) {
        let fm = FileManager.default
        let updates = store.otaDir.appendingPathComponent("updates")
        for name in (try? fm.contentsOfDirectory(atPath: updates.path)) ?? [] where !keep.contains(name) {
            try? fm.removeItem(at: updates.appendingPathComponent(name))
        }
        try? fm.removeItem(at: store.otaDir.appendingPathComponent("downloads"))
    }
}
