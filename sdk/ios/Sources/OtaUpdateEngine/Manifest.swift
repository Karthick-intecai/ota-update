import Foundation

/// One file of an update, as listed in its signed manifest. `sha256` is lowercase hex.
public struct ManifestFile: Equatable {
    public var path: String
    public var sha256: String
    public var size: Int64
    /// Where to download it from: covered by the signature, like every other field.
    public var url: String
}

/// A verified update description. `createdAtMillis` mirrors the Kotlin engine (epoch milliseconds).
public struct Manifest: Equatable {
    public var id: String
    public var createdAtMillis: Int64
    public var runtimeVersion: String
    public var platform: String
    /// The server's per-app commit order (native-v1); higher is newer.
    public var sequence: Int64
    public var launchAsset: ManifestFile
    public var assets: [ManifestFile]

    public var files: [ManifestFile] { [launchAsset] + assets }

    struct ParseError: Error { let reason: String }

    private static let safeSegment = try! NSRegularExpression(pattern: "^[A-Za-z0-9._-]+$")

    private static func isSafe(_ s: String) -> Bool {
        !s.isEmpty && s != "." && s != ".."
            && safeSegment.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil
    }

    /// One part of a file path. React Native's iOS asset paths hold `@` (scoped npm packages and
    /// `@2x`/`@3x` images), spaces and `+`, so any character is allowed except what could leave the
    /// update's folder or confuse the file system: empty, `.` and `..` parts, backslashes and control
    /// characters (the server's rule, plus control characters). Callers split paths on Unicode
    /// scalars, not Characters: a "/" followed by a combining mark is one Character, so a Character
    /// split would hide "../" inside one part.
    private static func isSafePathPart(_ s: String) -> Bool {
        !s.isEmpty && s != "." && s != ".."
            && !s.unicodeScalars.contains { $0 == "\\" || $0.value < 0x20 || $0.value == 0x7F }
    }

    /// Parses manifest JSON. Throws on any missing or malformed field.
    static func parse(_ data: Data) throws -> Manifest {
        guard let o = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw ParseError(reason: "not an object")
        }
        func str(_ d: [String: Any], _ k: String) throws -> String {
            guard let v = d[k] as? String else { throw ParseError(reason: "missing \(k)") }
            return v
        }
        func file(_ any: Any?) throws -> ManifestFile {
            guard let f = any as? [String: Any] else { throw ParseError(reason: "bad file") }
            let path = try str(f, "path")
            guard path.unicodeScalars.split(separator: "/", omittingEmptySubsequences: false)
                .allSatisfy({ isSafePathPart(String(String.UnicodeScalarView($0))) })
            else { throw ParseError(reason: "unsafe path \(path)") }
            let sha = try str(f, "sha256").lowercased()
            guard sha.count == 64, sha.allSatisfy({ $0.isHexDigit }) else { throw ParseError(reason: "bad sha256") }
            guard let size = (f["size"] as? NSNumber)?.int64Value, size >= 0 else { throw ParseError(reason: "bad size") }
            let url = try str(f, "url")
            guard url.hasPrefix("https://") || url.hasPrefix("http://") else { throw ParseError(reason: "bad url") }
            return ManifestFile(path: path, sha256: sha, size: size, url: url)
        }
        func int64(_ d: [String: Any], _ k: String) throws -> Int64 {
            guard let n = d[k] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { throw ParseError(reason: "missing \(k)") }
            return n.int64Value
        }
        let id = try str(o, "id")
        guard isSafe(id) else { throw ParseError(reason: "bad id") }
        guard let assets = o["assets"] as? [Any] else { throw ParseError(reason: "missing assets") }
        return Manifest(
            id: id,
            createdAtMillis: try parseIso(try str(o, "createdAt")),
            runtimeVersion: try str(o, "runtimeVersion"),
            platform: try str(o, "platform"),
            sequence: try int64(o, "sequence"),
            launchAsset: try file(o["launchAsset"]),
            assets: try assets.map(file))
    }

    /// ISO-8601 UTC with milliseconds, as JavaScript's toISOString() writes it.
    static func parseIso(_ s: String) throws -> Int64 {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard let d = f.date(from: s) else { throw ParseError(reason: "bad date \(s)") }
        return Int64((d.timeIntervalSince1970 * 1000).rounded())
    }
}
