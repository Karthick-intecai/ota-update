import Foundation

public struct OTAConfig: Equatable {
    public var serverURL: URL
    public var runtimeVersion: String
    public var publicKey: Data
    public var platform = "ios"

    public init(serverURL: URL, runtimeVersion: String, publicKey: Data) {
        self.serverURL = serverURL
        self.runtimeVersion = runtimeVersion
        self.publicKey = publicKey
    }

    /// Reads Info.plist keys OTAServerURL, OTARuntimeVersion and OTAPublicKey (base64, 32 raw bytes).
    public static func fromBundle(_ bundle: Bundle = .main) -> OTAConfig? {
        guard let s = bundle.object(forInfoDictionaryKey: "OTAServerURL") as? String, let url = URL(string: s),
              let rv = bundle.object(forInfoDictionaryKey: "OTARuntimeVersion") as? String,
              let k = bundle.object(forInfoDictionaryKey: "OTAPublicKey") as? String,
              let key = Data(base64Encoded: k), key.count == 32 else { return nil }
        return OTAConfig(serverURL: url, runtimeVersion: rv, publicKey: key)
    }
}
