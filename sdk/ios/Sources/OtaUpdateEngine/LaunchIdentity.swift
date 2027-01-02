import Foundation

/// What this process launched, for `@ota/observability` (contract: sdk/test-vectors/observability/README.md).
/// Written to `<otaDir>/launch-identity.json` after every launch decision; `updateId` nil = built-in bundle.
public struct LaunchIdentity: Equatable {
    public static let file = "launch-identity.json"

    public var pid: Int32
    public var updateId: String?
    public var runtimeVersion: String?
    public var channel: String?
    public var deviceId: String?

    public init(pid: Int32, updateId: String?, runtimeVersion: String?, channel: String?, deviceId: String?) {
        self.pid = pid; self.updateId = updateId; self.runtimeVersion = runtimeVersion
        self.channel = channel; self.deviceId = deviceId
    }

    /// Writes atomically (a temp file, then replaced). Never throws; false when it couldn't write.
    @discardableResult
    public static func write(dir: URL, _ id: LaunchIdentity) -> Bool {
        let json: [String: Any] = [
            "v": 1,
            "pid": Int(id.pid),
            "updateId": id.updateId ?? "embedded",
            "runtimeVersion": id.runtimeVersion as Any? ?? NSNull(),
            "channel": id.channel as Any? ?? NSNull(),
            "deviceId": id.deviceId as Any? ?? NSNull(),
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: json) else { return false }
        return (try? data.write(to: dir.appendingPathComponent(file), options: .atomic)) != nil
    }

    /// The last written identity, or nil when missing or unreadable.
    public static func read(dir: URL) -> LaunchIdentity? {
        guard let data = try? Data(contentsOf: dir.appendingPathComponent(file)),
              let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let pid = o["pid"] as? Int, let update = o["updateId"] as? String else { return nil }
        return LaunchIdentity(pid: Int32(pid), updateId: update == "embedded" ? nil : update,
                              runtimeVersion: o["runtimeVersion"] as? String,
                              channel: o["channel"] as? String, deviceId: o["deviceId"] as? String)
    }
}
