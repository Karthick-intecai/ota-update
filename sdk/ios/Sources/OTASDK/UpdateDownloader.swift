import CryptoKit
import Foundation

struct HashMismatchError: Error, CustomStringConvertible { let description: String }

/// Downloads an update's files into downloads/<id>/, verifies them, then renames into updates/<id>/.
final class UpdateDownloader {
    private let fetcher: HTTPFetcher
    private let otaDir: URL
    private let fm = FileManager.default

    init(fetcher: HTTPFetcher, otaDir: URL) {
        self.fetcher = fetcher
        self.otaDir = otaDir
    }

    /// Returns updates/<id>. Same contract as the Kotlin engine: resume with Range, delete a file that
    /// fails its hash (never resumed) and throw HashMismatchError, leave updates/ untouched otherwise.
    func download(_ m: Manifest, manifestBytes: Data, assetURL: (ManifestFile) throws -> URL) throws -> URL {
        let dl = otaDir.appendingPathComponent("downloads/\(m.id)")
        try fm.createDirectory(at: dl, withIntermediateDirectories: true)
        for f in m.files { try fetch(f, to: dl.appendingPathComponent(f.path), from: try assetURL(f)) }
        FaultPoints.hit(FaultPoints.afterDownload)
        for f in m.files {
            let file = dl.appendingPathComponent(f.path)
            if try Self.sha256(file) != f.sha256 {
                try? fm.removeItem(at: file)
                throw HashMismatchError(description: "sha256 mismatch for \(f.path)")
            }
        }
        FaultPoints.hit(FaultPoints.afterHashCheck)
        let mf = dl.appendingPathComponent("manifest.json")
        fm.createFile(atPath: mf.path, contents: nil)
        let h = try FileHandle(forWritingTo: mf)
        try h.write(contentsOf: manifestBytes)
        try h.synchronize()
        try h.close()
        FaultPoints.hit(FaultPoints.beforeRename)
        let dest = otaDir.appendingPathComponent("updates/\(m.id)")
        try fm.createDirectory(at: dest.deletingLastPathComponent(), withIntermediateDirectories: true)
        if fm.fileExists(atPath: dest.path) { try fm.removeItem(at: dest) }
        try fm.moveItem(at: dl, to: dest)
        return dest
    }

    private func size(_ url: URL) -> Int64 {
        ((try? fm.attributesOfItem(atPath: url.path))?[.size] as? NSNumber)?.int64Value ?? -1
    }

    private func fetch(_ f: ManifestFile, to target: URL, from url: URL) throws {
        try fm.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
        if size(target) > f.size { try? fm.removeItem(at: target) }
        if size(target) == f.size { return }  // complete; the hash check decides
        let have = max(size(target), 0)
        let headers = have > 0 ? ["Range": "bytes=\(have)-"] : [:]
        _ = try fetcher.stream(url, headers: headers, into: target) { status, h in
            switch status {
            case 206:
                guard have > 0, h["content-range"]?.hasPrefix("bytes \(have)-") == true else {
                    throw HTTPError(description: "unexpected Content-Range for \(f.path)")
                }
                return true
            case 200: return false
            default: throw HTTPError(description: "HTTP \(status) for \(f.path)")
            }
        }
        guard size(target) == f.size else { throw HTTPError(description: "size \(size(target)) != \(f.size) for \(f.path)") }
    }

    static func sha256(_ url: URL) throws -> String {
        let h = try FileHandle(forReadingFrom: url)
        defer { try? h.close() }
        var hasher = SHA256()
        while let chunk = try h.read(upToCount: 64 * 1024), !chunk.isEmpty { hasher.update(data: chunk) }
        return hasher.finalize().map { String(format: "%02x", $0) }.joined()
    }
}
