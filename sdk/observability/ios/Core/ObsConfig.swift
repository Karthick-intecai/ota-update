import Foundation

/// Where and how to send reports. No ingest key: the SDK does nothing (plan Global Constraints).
public struct ObsConfig: Equatable {
    public var ingestKey: String
    public var appId: String
    public var serverURL: URL
    var envelopeURL: URL { serverURL.appendingPathComponent("i/v1/envelope") }

    public init(ingestKey: String, appId: String, serverURL: URL) {
        self.ingestKey = ingestKey; self.appId = appId; self.serverURL = serverURL
    }

    /// Reads `OTAIngestKey`, `OTAAppId` and `OTAServerURL` from Info.plist.
    public static func fromInfoPlist(_ bundle: Bundle = .main) -> ObsConfig? {
        fromValues { bundle.object(forInfoDictionaryKey: $0) as? String }
    }

    public static func fromValues(_ get: (String) -> String?) -> ObsConfig? {
        func value(_ k: String) -> String? { get(k)?.trimmingCharacters(in: .whitespaces).nilIfEmpty }
        guard let key = value("OTAIngestKey"), let appId = value("OTAAppId"),
              let raw = value("OTAServerURL"), let url = URL(string: raw.hasSuffix("/") ? String(raw.dropLast()) : raw)
        else { return nil }
        return ObsConfig(ingestKey: key, appId: appId, serverURL: url)
    }
}

extension String {
    var nilIfEmpty: String? { isEmpty ? nil : self }
}
