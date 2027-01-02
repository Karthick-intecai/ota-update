import Foundation

/// Cuts a report to the server's per-field limits (`server/src/ingest/envelope.ts`) and to under
/// 200 KB, so the server never refuses or drops it. The crashing thread is kept whole; other
/// threads, images, breadcrumbs and the JS stack give way first. Same rules as Android's Limits.kt.
public enum Limits {
    public static let maxReportBytes = 200_000
    static let maxThreads = 200, maxCrashedFrames = 500, maxOtherFrames = 100

    public static func fit(_ event: [String: Any]) -> [String: Any] {
        var o = event
        if var ex = o["exception"] as? [String: Any] {
            cut(&ex, "type", 500); cut(&ex, "value", 5000); o["exception"] = ex
        }
        cut(&o, "message", 10_000)
        cut(&o, "jsStack", 100_000)
        if let tags = o["tags"] as? [String: Any] {
            var fixed: [String: Any] = [:]
            for (k, v) in tags { fixed[String(k.prefix(200))] = String(String(describing: v).prefix(1000)) }
            o["tags"] = fixed
        }
        if let crumbs = o["breadcrumbs"] as? [[String: Any]] {
            o["breadcrumbs"] = crumbs.suffix(100).map { c -> [String: Any] in
                var c = c; cut(&c, "category", 100); cut(&c, "message", 2000); return c
            }
        }
        if let threads = o["threads"] as? [[String: Any]] { o["threads"] = fitThreads(threads) }
        if let images = o["images"] as? [[String: Any]] {
            o["images"] = images.prefix(2000).map { i -> [String: Any] in var i = i; cut(&i, "name", 500); return i }
        }
        shrink(&o)
        return o
    }

    private static func crashed(_ t: [String: Any]) -> Bool { t["crashed"] as? Bool ?? false }

    private static func fitThreads(_ threads: [[String: Any]]) -> [[String: Any]] {
        let ordered = threads.filter(crashed) + threads.filter { !crashed($0) }
        return ordered.prefix(maxThreads).map { t -> [String: Any] in
            var t = t
            let max = crashed(t) ? maxCrashedFrames : maxOtherFrames
            let frames = (t["frames"] as? [[String: Any]]) ?? []
            t["frames"] = frames.prefix(max).map { f -> [String: Any] in
                var f = f; cut(&f, "function", 1000); cut(&f, "module", 500); cut(&f, "file", 1000); return f
            }
            cut(&t, "name", 200)
            return t
        }
    }

    private static func size(_ o: [String: Any]) -> Int {
        (try? JSONSerialization.data(withJSONObject: o).count) ?? Int.max
    }

    /// Drops the least useful parts, in order, until the report is small enough.
    private static func shrink(_ o: inout [String: Any]) {
        let steps: [(inout [String: Any]) -> Void] = [
            { keepThreads(&$0, others: 20) },
            { $0.removeValue(forKey: "images") },
            { keepThreads(&$0, others: 0) },
            { $0.removeValue(forKey: "breadcrumbs") },
            { cut(&$0, "jsStack", 20_000) },
            { cut(&$0, "message", 2000) },
        ]
        for step in steps {
            if size(o) <= maxReportBytes { return }
            step(&o)
        }
    }

    /// Keeps the crashing threads and at most `others` of the rest.
    private static func keepThreads(_ o: inout [String: Any], others: Int) {
        guard let threads = o["threads"] as? [[String: Any]] else { return }
        var left = others
        o["threads"] = threads.filter { t in
            if crashed(t) { return true }
            if left > 0 { left -= 1; return true }
            return false
        }
    }

    private static func cut(_ o: inout [String: Any], _ key: String, _ max: Int) {
        if let v = o[key] as? String, v.count > max { o[key] = String(v.prefix(max)) }
    }
}
