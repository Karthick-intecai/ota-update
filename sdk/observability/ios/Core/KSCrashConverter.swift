import Foundation

/// Turns a KSCrash report (its JSON dictionary) into our `crash` event: mechanism from the error
/// type, threads with raw addresses (crashed thread first), images with UUID and load address, and
/// the identity the crashed process stored in KSCrash user info (`otaIdentity`). Returns nil for a
/// report that isn't ours to send (React Native's or expo-updates' copy of a JS fatal already reported,
/// `otaJsFatal`).
public enum KSCrashConverter {
    static func hex(_ n: Any?) -> String? {
        guard let v = (n as? NSNumber)?.uint64Value else { return nil }
        return String(format: "0x%016llx", v)
    }

    static func timestamp(_ v: Any?) -> String {
        if let s = v as? String {
            let f = ISO8601DateFormatter()
            if let d = f.date(from: s) { return Time.iso(Int64(d.timeIntervalSince1970 * 1000)) }
            return s
        }
        if let n = (v as? NSNumber)?.doubleValue {
            // KSCrash writes microseconds in newer reports, seconds in older ones.
            let ms = n > 1e14 ? n / 1000 : n * 1000
            return Time.iso(Int64(ms))
        }
        return Time.iso(Time.nowMs())
    }

    /// The crashing thread's symbol names.
    private static func crashedStack(_ crash: [String: Any]) -> [String] {
        let threads = crash["threads"] as? [[String: Any]] ?? []
        guard let t = threads.first(where: { $0["crashed"] as? Bool ?? false }) else { return [] }
        let contents = (t["backtrace"] as? [String: Any])?["contents"] as? [[String: Any]] ?? []
        return contents.compactMap { $0["symbol_name"] as? String }
    }

    public static func convert(_ report: [String: Any], fallback: EventIdentity) -> Event? {
        guard let crash = report["crash"] as? [String: Any], let error = crash["error"] as? [String: Any] else { return nil }
        let system = report["system"] as? [String: Any] ?? [:]
        let executable = system["CFBundleExecutable"] as? String

        let kind = error["type"] as? String ?? "signal"
        let user = report["user"] as? [String: Any] ?? [:]
        // React Native's native copy (RCTFatalException) of a fatal JS error the JS handler already
        // reported in this process (it set otaJsFatal): a duplicate.
        if kind == "nsexception", user["otaJsFatal"] != nil,
           ((error["nsexception"] as? [String: Any])?["name"] as? String)?.hasPrefix("RCTFatalException") == true {
            return nil
        }
        // Other native copies of the same JS fatal: React Native re-throws it from a TurboModule call, and
        // expo-updates re-raises it from EXUpdates.ErrorRecovery.crash. KSCrash may record either as a Mach
        // exception; both show an Objective-C exception being thrown on the crashing thread.
        let objcThrow: Set<String> = ["objc_exception_throw", "objc_exception_rethrow"]
        if user["otaJsFatal"] != nil, crashedStack(crash).contains(where: { objcThrow.contains($0) }) {
            return nil
        }
        let signal = error["signal"] as? [String: Any]
        let mach = error["mach"] as? [String: Any]
        let addr = "0x" + String((error["address"] as? NSNumber)?.uint64Value ?? 0, radix: 16)
        let exception: ExceptionInfo
        switch kind {
        case "nsexception":
            let ns = error["nsexception"] as? [String: Any]
            exception = ExceptionInfo(type: ns?["name"] as? String ?? "NSException", value: error["reason"] as? String ?? ns?["reason"] as? String ?? "",
                                      mechanism: "nsexception", handled: false)
        case "cpp_exception":
            let cpp = error["cpp_exception"] as? [String: Any]
            exception = ExceptionInfo(type: cpp?["name"] as? String ?? "C++ exception", value: error["reason"] as? String ?? "",
                                      mechanism: "cpp", handled: false)
        case "mach":
            exception = ExceptionInfo(type: mach?["exception_name"] as? String ?? "EXC_UNKNOWN",
                                      value: "\(signal?["name"] as? String ?? "signal") at \(addr)", mechanism: "mach", handled: false)
        default:
            exception = ExceptionInfo(type: signal?["name"] as? String ?? "SIGNAL",
                                      value: "\(signal?["code_name"] as? String ?? "signal \(signal?["signal"] ?? "")") at \(addr)",
                                      mechanism: "signal", handled: false)
        }

        let rawThreads = crash["threads"] as? [[String: Any]] ?? []
        let threads = rawThreads.map { t -> ThreadInfo in
            let contents = (t["backtrace"] as? [String: Any])?["contents"] as? [[String: Any]] ?? []
            let frames = contents.map { f -> Frame in
                let module = f["object_name"] as? String
                return Frame(function: f["symbol_name"] as? String, module: module, address: hex(f["instruction_addr"]),
                             inApp: executable.map { module == $0 })
            }
            return ThreadInfo(id: "\(t["index"] ?? 0)", name: (t["name"] as? String) ?? (t["dispatch_queue"] as? String),
                              crashed: t["crashed"] as? Bool ?? false, frames: frames)
        }.sorted { $0.crashed && !$1.crashed }

        let images = (report["binary_images"] as? [[String: Any]] ?? []).compactMap { i -> ImageInfo? in
            guard let uuid = i["uuid"] as? String, let load = hex(i["image_addr"]) else { return nil }
            let name = (i["name"] as? String).map { ($0 as NSString).lastPathComponent } ?? "?"
            return ImageInfo(name: name, uuid: uuid, loadAddress: load, size: (i["image_size"] as? NSNumber)?.int64Value)
        }

        var identity = fallback
        if let raw = user["otaIdentity"] as? String,
           let stored = try? JSONDecoder().decode(EventIdentity.self, from: Data(raw.utf8)) { identity = stored }

        let device = DeviceInfo(model: system["machine"] as? String ?? "", osVersion: system["system_version"] as? String ?? "",
                                arch: system["cpu_arch"] as? String ?? "")
        return Event(type: "crash", timestamp: timestamp((report["report"] as? [String: Any])?["timestamp"]), level: "fatal",
                     identity: identity, exception: exception, threads: threads, images: images, device: device)
    }
}
