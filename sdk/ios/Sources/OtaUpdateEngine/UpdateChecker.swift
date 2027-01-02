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

    private func manifestURL(runningId: String?) throws -> URL {
        let path = config.serverURL.appendingPathComponent("v1/native").appendingPathComponent(config.appId)
            .appendingPathComponent("manifest")
        var c = URLComponents(url: path, resolvingAgainstBaseURL: false)!
        var items = [URLQueryItem(name: "platform", value: config.platform),
                     URLQueryItem(name: "runtimeVersion", value: config.runtimeVersion),
                     URLQueryItem(name: "channel", value: config.channel),
                     URLQueryItem(name: "deviceId", value: try deviceId())]
        if let id = runningId { items.append(URLQueryItem(name: "currentUpdateId", value: id)) }
        c.queryItems = items
        // URLComponents leaves "/" and "+" alone in query values; encode them so channel and ids survive.
        c.percentEncodedQuery = c.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
            .replacingOccurrences(of: "/", with: "%2F")
        return c.url!
    }

    /// The per-install id, created and saved on first use.
    private func deviceId() throws -> String {
        lock.lock(); defer { lock.unlock() }
        var s = store.read()
        if let id = s.deviceId { return id }
        let id = UUID().uuidString.lowercased()
        s.deviceId = id
        try store.write(s)
        return id
    }

    /// Shared by every checker: the launch check and checkForUpdate() create separate instances.
    private static let checkLock = NSLock()

    /// One check at a time per process: concurrent checks would share downloads/ and updates/<id>.
    func checkAndInstall(runningId: String?) -> CheckResult {
        Self.checkLock.lock(); defer { Self.checkLock.unlock() }
        do { return try check(runningId) } catch { return .failed(String(describing: error)) }
    }

    private func check(_ runningId: String?) throws -> CheckResult {
        let r = try fetcher.get(try manifestURL(runningId: runningId), headers: [:])
        if r.status == 204 { return .noUpdate }
        guard r.status == 200 else { return .failed("HTTP \(r.status)") }
        guard let env = (try? JSONSerialization.jsonObject(with: r.body)) as? [String: Any],
              let kind = env["kind"] as? String,
              let p = env["payload"] as? String, let s = env["signature"] as? String,
              let payload = Data(base64Encoded: p), let signature = Data(base64Encoded: s)
        else { return .failed("malformed envelope") }
        guard kind == "release" || kind == "rollback" else { return .rejected("unknown kind \(kind)") }
        let verified: Verified
        do {
            let (key, serial) = try signingKey(env["keyCertificate"] as? [String: Any])
            verified = try ManifestVerifier.verify(payload: payload, signature: signature, publicKey: key,
                                                   platform: config.platform, runtimeVersion: config.runtimeVersion)
            if let serial { try rememberSerial(serial) }
        } catch let e as VerificationError { return .rejected(e.description) }
        switch verified {
        case .rollBackToEmbedded(let sequence):
            return kind == "rollback" ? try applyRollback(sequence) : .rejected("release reply is a rollback")
        case .update(let m):
            return kind == "release" ? try install(m, payload, runningId: runningId) : .rejected("rollback reply is a release")
        }
    }

    /// The highest key serial accepted for this app (0: none yet).
    private func keySerial(_ s: EngineState) -> Int64 { s.keySerialAppId == config.appId ? s.keySerial : 0 }

    /// The key to verify a reply with, and the serial to remember once it verifies (nil without recovery
    /// keys). A key certificate counts only when the app has recovery keys; the embedded key counts as
    /// serial 1, so it is refused once a higher serial has been accepted.
    private func signingKey(_ certificate: [String: Any]?) throws -> (Data, Int64?) {
        if config.recoveryKeys.isEmpty {
            guard let k = config.publicKey else { throw VerificationError(description: "no signing key") }
            return (k, nil)
        }
        let stored = keySerial(store.read())
        if let certificate {
            guard let p = certificate["payload"] as? String, let s = certificate["signature"] as? String,
                  let payload = Data(base64Encoded: p), let signature = Data(base64Encoded: s) else {
                throw VerificationError(description: "malformed key certificate")
            }
            let cert = try KeyCertificates.verify(payload: payload, signature: signature, recoveryKeys: config.recoveryKeys,
                                                  appId: config.appId, minSerial: stored)
            return (cert.publicKey, cert.serial)
        }
        guard let embedded = config.publicKey else {
            throw VerificationError(description: "no key certificate and no embedded key")
        }
        guard stored <= 1 else { throw VerificationError(description: "embedded key refused: key serial \(stored) was accepted") }
        return (embedded, 1)
    }

    private func rememberSerial(_ serial: Int64) throws {
        lock.lock(); defer { lock.unlock() }
        var s = store.read()
        guard serial > keySerial(s) else { return }
        s.keySerial = serial; s.keySerialAppId = config.appId
        try store.write(s)
    }

    private var scope: String { "\(config.appId)\n\(config.runtimeVersion)" }

    /// The highest accepted sequence and last applied rollback, reset when the app or runtime changes.
    private func seen(_ s: EngineState) -> (highest: Int64, rolledBack: Int64?) {
        s.sequenceScope == scope ? (s.highestSequence, s.rolledBackSequence) : (0, nil)
    }

    private func applyRollback(_ sequence: Int64) throws -> CheckResult {
        lock.lock(); defer { lock.unlock() }
        var s = store.read()
        let (highest, rolledBack) = seen(s)
        if sequence == rolledBack { return .noUpdate }
        if sequence <= highest { return .rejected("replay: rollback \(sequence) <= \(highest)") }
        s.current = nil; s.lastGood = nil; s.pending = nil
        s.rolledBackSequence = sequence; s.highestSequence = sequence; s.sequenceScope = scope
        try store.write(s)
        try? FileManager.default.removeItem(at: store.otaDir.appendingPathComponent("downloads"))
        return .rolledBack
    }

    private func install(_ m: Manifest, _ payload: Data, runningId: String?) throws -> CheckResult {
        let s = store.read()
        if s.badIds.contains(m.id) || m.id == s.current { return .noUpdate }
        let highest = seen(s).highest
        if m.sequence <= highest { return .rejected("replay: release \(m.sequence) <= \(highest)") }
        do {
            _ = try downloader.download(m, manifestBytes: payload) { f in
                guard let u = URL(string: f.url) else { throw URLError(.badURL) }
                return u
            }
        } catch let e as HashMismatchError {
            try? FileManager.default.removeItem(at: store.otaDir.appendingPathComponent("downloads/\(m.id)"))
            return .rejected(e.description)
        }
        FaultPoints.hit(FaultPoints.afterRenameBeforeState)
        lock.lock(); defer { lock.unlock() }
        var now = store.read()
        now.current = m.id
        now.highestSequence = m.sequence
        now.sequenceScope = scope
        try store.write(now)
        FaultPoints.hit(FaultPoints.afterStateWrite)
        // Never delete the folder this process is running from (it may still be pending, not lastGood).
        cleanup(keep: Set([m.id] + [now.lastGood, runningId].compactMap { $0 }))
        return .installed(m.id)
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
