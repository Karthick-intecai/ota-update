import Foundation

/// `bundleURL` nil means the built-in bundle. `wipeUpdates` asks the caller to delete `updates/`.
public struct LaunchDecision: Equatable {
    public var bundleURL: URL?
    public var updateId: String?
    public var newState: EngineState
    public var wipeUpdates = false
}

public enum LaunchDecider {
    /// Rollback thresholds from the spec: fixed, not tunable.
    static let unhealthyStartsToRollBack = 2

    public static func decide(state: EngineState, binaryId: String, updatesDir: URL,
                              readManifest: (String) -> Manifest?) -> LaunchDecision {
        if let old = state.binaryId, old != binaryId {
            // A store update wipes the updates but keeps the device id (spec §6.2: its rollout bucket stays)
            // and the highest key serial (a recovery rotation must survive it).
            var s = EngineState.empty
            s.binaryId = binaryId
            s.deviceId = state.deviceId
            s.keySerial = state.keySerial
            s.keySerialAppId = state.keySerialAppId
            return LaunchDecision(bundleURL: nil, updateId: nil, newState: s, wipeUpdates: true)
        }
        var s = state
        s.binaryId = binaryId

        if let p = s.pending, p.id == s.current, p.handlerFailed || p.startedUnhealthy >= unhealthyStartsToRollBack {
            s.badIds.insert(p.id)
            s.current = s.lastGood
            s.pending = nil
        }

        func launchable(_ id: String?) -> URL? {
            guard let id, !s.badIds.contains(id), let m = readManifest(id) else { return nil }
            let f = updatesDir.appendingPathComponent(id).appendingPathComponent(m.launchAsset.path)
            guard let size = (try? FileManager.default.attributesOfItem(atPath: f.path))?[.size] as? NSNumber,
                  size.int64Value == m.launchAsset.size else { return nil }
            return f
        }

        var chosen: String?
        var url = launchable(s.current)
        if url != nil { chosen = s.current } else {
            url = launchable(s.lastGood)
            if url != nil { chosen = s.lastGood }
        }

        if let c = chosen, c != s.lastGood {
            let prev = s.pending?.id == c ? s.pending!.startedUnhealthy : 0
            s.pending = PendingLaunch(id: c, startedUnhealthy: prev + 1, handlerFailed: false)
        } else {
            s.pending = nil
        }
        s.current = chosen
        return LaunchDecision(bundleURL: url, updateId: chosen, newState: s)
    }
}
