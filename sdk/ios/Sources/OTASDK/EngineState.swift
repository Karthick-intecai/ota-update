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
    public var rolledBackAtMillis: Int64?
    public var binaryId: String?

    public static let empty = EngineState(current: nil, lastGood: nil, pending: nil, badIds: [],
                                          rolledBackAtMillis: nil, binaryId: nil)
}
