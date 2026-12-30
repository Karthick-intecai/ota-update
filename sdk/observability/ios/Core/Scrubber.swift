import Foundation

/// The same rules as the server (`server/src/ingest/scrub.ts`): secret-looking keys get
/// `[redacted]`, `ip` / `ipAddress` keys are removed, in tags, contexts and breadcrumb data.
public enum Scrubber {
    static let secretParts = ["password", "passwd", "secret", "token", "authorization", "cookie", "api_key", "apikey", "session"]

    static func isSecret(_ k: String) -> Bool { let l = k.lowercased(); return secretParts.contains { l.contains($0) } }
    static func isIP(_ k: String) -> Bool { let l = k.lowercased(); return l == "ip" || l == "ipaddress" }

    static func value(_ v: Any) -> Any {
        if let o = v as? [String: Any] { return object(o) }
        if let a = v as? [Any] { return a.map(value) }
        return v
    }

    static func object(_ o: [String: Any]) -> [String: Any] {
        var out: [String: Any] = [:]
        for (k, v) in o where !isIP(k) { out[k] = isSecret(k) ? "[redacted]" : value(v) }
        return out
    }

    public static func scrub(_ event: [String: Any]) -> [String: Any] {
        var out = event
        if let t = out["tags"] as? [String: Any] { out["tags"] = object(t) }
        if let c = out["contexts"] as? [String: Any] { out["contexts"] = object(c) }
        if let list = out["breadcrumbs"] as? [[String: Any]] {
            out["breadcrumbs"] = list.map { b -> [String: Any] in
                var b = b
                if let d = b["data"] as? [String: Any] { b["data"] = object(d) }
                return b
            }
        }
        return out
    }
}
