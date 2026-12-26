import Foundation

public struct OTAConfig: Equatable {
    public var serverURL: URL
    /// The app's public id (`app_…`).
    public var appId: String
    /// `<environment>` or `<environment>/<channel>`.
    public var channel = "production"
    public var runtimeVersion: String
    public var publicKey: Data
    public var platform = "ios"

    public init(serverURL: URL, appId: String, runtimeVersion: String, publicKey: Data) {
        self.serverURL = serverURL
        self.appId = appId
        self.runtimeVersion = runtimeVersion
        self.publicKey = publicKey
    }

    /// Reads Info.plist keys OTAServerURL, OTAAppId, OTAChannel (optional, default production),
    /// OTARuntimeVersion and OTAPublicKey (base64, 32 raw bytes).
    public static func fromBundle(_ bundle: Bundle = .main) -> OTAConfig? {
        guard let s = bundle.object(forInfoDictionaryKey: "OTAServerURL") as? String,
              let url = URL(string: s.hasSuffix("/") ? String(s.dropLast()) : s),
              let appId = bundle.object(forInfoDictionaryKey: "OTAAppId") as? String, !appId.isEmpty,
              let rv = bundle.object(forInfoDictionaryKey: "OTARuntimeVersion") as? String,
              let k = bundle.object(forInfoDictionaryKey: "OTAPublicKey") as? String,
              let key = Data(base64Encoded: k), key.count == 32 else { return nil }
        var c = OTAConfig(serverURL: url, appId: appId, runtimeVersion: rv, publicKey: key)
        if let ch = bundle.object(forInfoDictionaryKey: "OTAChannel") as? String, !ch.isEmpty { c.channel = ch }
        return c
    }
}
