import Foundation

/// The build, update and install a report came from (wire format: sdk/test-vectors/observability).
public struct EventIdentity: Equatable, Codable {
    public var appId: String
    public var platform: String
    public var nativeVersion: String
    public var nativeBuild: String
    public var runtimeVersion: String?
    public var updateId: String?
    public var channel: String?
    public var installId: String
    /// `native` (engine file), `js` (set from JavaScript), `late`, or `unknown`.
    public var identitySource: String

    public init(appId: String, platform: String, nativeVersion: String, nativeBuild: String, runtimeVersion: String?,
                updateId: String?, channel: String?, installId: String, identitySource: String) {
        self.appId = appId; self.platform = platform; self.nativeVersion = nativeVersion; self.nativeBuild = nativeBuild
        self.runtimeVersion = runtimeVersion; self.updateId = updateId; self.channel = channel
        self.installId = installId; self.identitySource = identitySource
    }

    func toJSON() -> [String: Any] {
        ["appId": appId, "platform": platform, "nativeVersion": nativeVersion, "nativeBuild": nativeBuild,
         "runtimeVersion": runtimeVersion ?? NSNull(), "updateId": updateId ?? NSNull(), "channel": channel ?? NSNull(),
         "installId": installId, "identitySource": identitySource]
    }
}

public struct ExceptionInfo: Equatable {
    public var type: String, value: String, mechanism: String, handled: Bool
    public init(type: String, value: String, mechanism: String, handled: Bool) {
        self.type = type; self.value = value; self.mechanism = mechanism; self.handled = handled
    }
}

public struct Frame: Equatable {
    public var function: String?, module: String?, file: String?, line: Int?, column: Int?, address: String?, inApp: Bool?
    public init(function: String? = nil, module: String? = nil, file: String? = nil, line: Int? = nil, column: Int? = nil,
                address: String? = nil, inApp: Bool? = nil) {
        self.function = function; self.module = module; self.file = file; self.line = line; self.column = column
        self.address = address; self.inApp = inApp
    }
    func toJSON() -> [String: Any] {
        var o: [String: Any] = [:]
        if let function { o["function"] = function }
        if let module { o["module"] = module }
        if let file { o["file"] = file }
        if let line { o["line"] = line }
        if let column { o["column"] = column }
        if let address { o["address"] = address }
        if let inApp { o["inApp"] = inApp }
        return o
    }
}

public struct ThreadInfo: Equatable {
    public var id: String, name: String?, crashed: Bool, frames: [Frame]
    public init(id: String, name: String?, crashed: Bool, frames: [Frame]) {
        self.id = id; self.name = name; self.crashed = crashed; self.frames = frames
    }
}

public struct ImageInfo: Equatable {
    public var name: String, uuid: String, loadAddress: String, size: Int64?
    public init(name: String, uuid: String, loadAddress: String, size: Int64?) {
        self.name = name; self.uuid = uuid; self.loadAddress = loadAddress; self.size = size
    }
}

public struct Breadcrumb {
    public var timestamp: String, category: String, message: String, data: [String: Any]?
    public init(timestamp: String, category: String, message: String, data: [String: Any]? = nil) {
        self.timestamp = timestamp; self.category = category; self.message = message; self.data = data
    }
    func toJSON() -> [String: Any] {
        var o: [String: Any] = ["timestamp": timestamp, "category": category, "message": message]
        if let data { o["data"] = data }
        return o
    }
}

public struct BundleInfo { public var updateId: String?, hash: String? }
public struct DeviceInfo: Equatable {
    public var model: String, osVersion: String, arch: String
    public init(model: String, osVersion: String, arch: String) { self.model = model; self.osVersion = osVersion; self.arch = arch }
}

public struct SessionInfo: Equatable {
    public var sessionId: String, seq: Int, status: String, startedAt: String, durationMs: Int64, errors: Int
}

/// One report. `type`: crash, error, anr, hang, message or session.
public struct Event {
    public var eventId: String, type: String, timestamp: String, level: String
    public var identity: EventIdentity
    public var exception: ExceptionInfo?
    public var threads: [ThreadInfo]?
    public var images: [ImageInfo]?
    public var jsStack: String?
    public var bundle: BundleInfo?
    public var message: String?
    public var breadcrumbs: [Breadcrumb]?
    public var tags: [String: String]?
    public var contexts: [String: Any]?
    public var device: DeviceInfo?
    public var session: SessionInfo?

    public init(eventId: String = UUID().uuidString.lowercased(), type: String, timestamp: String, level: String, identity: EventIdentity,
                exception: ExceptionInfo? = nil, threads: [ThreadInfo]? = nil, images: [ImageInfo]? = nil, jsStack: String? = nil,
                bundle: BundleInfo? = nil, message: String? = nil, breadcrumbs: [Breadcrumb]? = nil, tags: [String: String]? = nil,
                contexts: [String: Any]? = nil, device: DeviceInfo? = nil, session: SessionInfo? = nil) {
        self.eventId = eventId; self.type = type; self.timestamp = timestamp; self.level = level; self.identity = identity
        self.exception = exception; self.threads = threads; self.images = images; self.jsStack = jsStack; self.bundle = bundle
        self.message = message; self.breadcrumbs = breadcrumbs; self.tags = tags; self.contexts = contexts
        self.device = device; self.session = session
    }

    public func toJSON() -> [String: Any] {
        var o: [String: Any] = ["eventId": eventId, "type": type, "timestamp": timestamp, "level": level, "identity": identity.toJSON()]
        if let e = exception { o["exception"] = ["type": e.type, "value": e.value, "mechanism": e.mechanism, "handled": e.handled] }
        if let threads {
            o["threads"] = threads.map { t -> [String: Any] in
                var j: [String: Any] = ["id": t.id, "crashed": t.crashed, "frames": t.frames.map { $0.toJSON() }]
                if let n = t.name { j["name"] = n }
                return j
            }
        }
        if let images {
            o["images"] = images.map { i -> [String: Any] in
                var j: [String: Any] = ["name": i.name, "uuid": i.uuid, "loadAddress": i.loadAddress]
                if let s = i.size { j["size"] = s }
                return j
            }
        }
        if let jsStack { o["jsStack"] = jsStack }
        if let b = bundle {
            var j: [String: Any] = ["updateId": b.updateId ?? NSNull()]
            if let h = b.hash { j["hash"] = h }
            o["bundle"] = j
        }
        if let message { o["message"] = message }
        if let breadcrumbs { o["breadcrumbs"] = breadcrumbs.map { $0.toJSON() } }
        if let tags { o["tags"] = tags }
        if let contexts { o["contexts"] = contexts }
        if let d = device { o["device"] = ["model": d.model, "osVersion": d.osVersion, "arch": d.arch] }
        if let s = session {
            o["session"] = ["sessionId": s.sessionId, "seq": s.seq, "status": s.status, "startedAt": s.startedAt,
                            "durationMs": s.durationMs, "errors": s.errors]
        }
        return o
    }
}

public enum Time {
    private static let formatter: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
    /// `2026-12-30T10:00:00.000Z`.
    public static func iso(_ ms: Int64) -> String { formatter.string(from: Date(timeIntervalSince1970: Double(ms) / 1000)) }
    public static func nowMs() -> Int64 { Int64(Date().timeIntervalSince1970 * 1000) }
}
