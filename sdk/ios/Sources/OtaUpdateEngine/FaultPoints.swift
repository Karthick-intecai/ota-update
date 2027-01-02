import Foundation
import os

/// Test-build-only fault injection for the POC 2 torture test. The killing code is compiled only
/// with the OTA_FAULT_INJECTION Swift condition; normal builds get no-ops.
enum FaultPoints {
    static let afterDownload = "AFTER_DOWNLOAD"
    static let afterHashCheck = "AFTER_HASH_CHECK"
    static let beforeRename = "BEFORE_RENAME"
    static let afterRenameBeforeState = "AFTER_RENAME_BEFORE_STATE"
    static let afterStateWrite = "AFTER_STATE_WRITE"
    static let duringLaunchDecision = "DURING_LAUNCH_DECISION"
    static let beforeHealthy = "BEFORE_HEALTHY"

    static var otaDir: URL?

    /// True if `point` is the armed point, and disarms it first: a point fires once. Otherwise a point hit on
    /// every launch (e.g. DURING_LAUNCH_DECISION) would kill every later launch and fake a brick.
    static func consumeIfArmed(_ dir: URL, _ point: String) -> Bool {
        let f = dir.appendingPathComponent("fault-point")
        guard let armed = try? String(contentsOf: f, encoding: .utf8),
              armed.trimmingCharacters(in: .whitespacesAndNewlines) == point else { return false }
        return (try? FileManager.default.removeItem(at: f)) != nil
    }

    #if OTA_FAULT_INJECTION
    static let isCompiledIn = true

    static func arm(_ point: String?) {
        guard let f = otaDir?.appendingPathComponent("fault-point") else { return }
        if let point, !point.isEmpty { try? Data(point.utf8).write(to: f) } else { try? FileManager.default.removeItem(at: f) }
    }

    static func hit(_ point: String) {
        guard let dir = otaDir, consumeIfArmed(dir, point) else { return }
        Logger(subsystem: "dev.ota.sdk", category: "engine").warning("FAULT_POINT hit=\(point, privacy: .public); exiting")
        exit(9)
    }
    #else
    static let isCompiledIn = false
    static func arm(_ point: String?) {}
    @inline(__always) static func hit(_ point: String) {}
    #endif
}
