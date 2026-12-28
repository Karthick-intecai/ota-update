import Foundation

public struct OTAConfig: Equatable {
    public var serverURL: URL
    /// The app's public id (`app_…`).
    public var appId: String
    /// `<environment>` or `<environment>/<channel>`.
    public var channel = "production"
    public var runtimeVersion: String
    /// The signing key built into the app (counts as key serial 1); optional when `recoveryKeys` are set.
    public var publicKey: Data?
    public var platform = "ios"
    /// The organization's recovery keys (raw Ed25519, 1 to 4): they vouch for signing keys by key certificate.
    public var recoveryKeys: [Data]

    public init(serverURL: URL, appId: String, runtimeVersion: String, publicKey: Data?, recoveryKeys: [Data] = []) {
        self.serverURL = serverURL
        self.appId = appId
        self.runtimeVersion = runtimeVersion
        self.publicKey = publicKey
        self.recoveryKeys = recoveryKeys
    }

    /// Reads Info.plist keys OTAServerURL, OTAAppId, OTAChannel (optional, default production),
    /// OTARuntimeVersion, OTAPublicKey (base64, 32 raw bytes) and OTARecoveryKeys (up to 4 such keys,
    /// comma-separated). OTAPublicKey is optional when OTARecoveryKeys is set.
    public static func fromBundle(_ bundle: Bundle = .main) -> OTAConfig? {
        fromValues { bundle.object(forInfoDictionaryKey: $0) as? String }
    }

    /// Parses the values `get` returns by Info.plist key; nil when a value is missing or invalid.
    public static func fromValues(_ get: (String) -> String?) -> OTAConfig? {
        func key(_ s: String) -> Data? {
            guard let d = Data(base64Encoded: s.trimmingCharacters(in: .whitespaces)), d.count == 32 else { return nil }
            return d
        }
        var recovery: [Data] = []
        if let list = get("OTARecoveryKeys") {
            let parts = list.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
            // 2 per set; a build made after a set replacement trusts the old and new sets (4).
            guard parts.count <= 4 else { return nil }
            for p in parts {
                guard let k = key(p) else { return nil }
                recovery.append(k)
            }
        }
        var publicKey: Data?
        if let k = get("OTAPublicKey"), !k.isEmpty {
            guard let d = key(k) else { return nil }
            publicKey = d
        }
        guard publicKey != nil || !recovery.isEmpty,
              let s = get("OTAServerURL"),
              let url = URL(string: s.hasSuffix("/") ? String(s.dropLast()) : s),
              let appId = get("OTAAppId"), !appId.isEmpty,
              let rv = get("OTARuntimeVersion") else { return nil }
        var c = OTAConfig(serverURL: url, appId: appId, runtimeVersion: rv, publicKey: publicKey, recoveryKeys: recovery)
        if let ch = get("OTAChannel"), !ch.isEmpty { c.channel = ch }
        return c
    }
}
