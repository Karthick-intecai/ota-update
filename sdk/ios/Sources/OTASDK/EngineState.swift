import Foundation

/// The update on trial: launches started without reaching healthy, and whether a crash handler fired.
public struct PendingLaunch: Codable, Equatable {
    public var id: String
    public var startedUnhealthy: Int
    public var handlerFailed: Bool
}

public struct EngineState: Codable, Equatable {
    public var current: String?
    public var lastGood: String?
    public var pending: PendingLaunch?
    public var badIds: Set<String>
    /// The signed sequence of the last rollback applied (native-v1 rollbacks carry no createdAt).
    public var rolledBackSequence: Int64?
    public var binaryId: String?
    /// A random per-install id sent with each check: the server's rollout bucket input.
    public var deviceId: String?
    /// The highest signed sequence accepted (release or rollback) within `sequenceScope`.
    public var highestSequence: Int64
    /// `"<appId>\n<runtimeVersion>"` the sequence numbers belong to; a change resets them.
    public var sequenceScope: String?
    /// State file format. POC 2 files have none and are discarded (spec §6.6 answer 6).
    public private(set) var version = EngineState.currentVersion
    static let currentVersion = 2

    public init(current: String?, lastGood: String?, pending: PendingLaunch?, badIds: Set<String>,
                rolledBackSequence: Int64?, binaryId: String?, deviceId: String? = nil,
                highestSequence: Int64 = 0, sequenceScope: String? = nil) {
        self.current = current; self.lastGood = lastGood; self.pending = pending; self.badIds = badIds
        self.rolledBackSequence = rolledBackSequence; self.binaryId = binaryId; self.deviceId = deviceId
        self.highestSequence = highestSequence; self.sequenceScope = sequenceScope
    }

    public static let empty = EngineState(current: nil, lastGood: nil, pending: nil, badIds: [],
                                          rolledBackSequence: nil, binaryId: nil)
}
