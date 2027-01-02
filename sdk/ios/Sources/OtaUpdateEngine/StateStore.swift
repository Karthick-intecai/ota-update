import Foundation

/// Reads and atomically writes `<otaDir>/state.json`.
public final class StateStore {
    public let otaDir: URL
    private var file: URL { otaDir.appendingPathComponent("state.json") }

    public init(otaDir: URL) { self.otaDir = otaDir }

    /// Never throws: missing, empty, corrupt or unreadable means `.empty`.
    public func read() -> EngineState {
        guard let data = try? Data(contentsOf: file),
              let s = try? JSONDecoder().decode(EngineState.self, from: data),
              s.version == EngineState.currentVersion else { return .empty }
        return s
    }

    /// Writes a temp file, fsyncs it, then renames it over state.json.
    public func write(_ state: EngineState) throws {
        try FileManager.default.createDirectory(at: otaDir, withIntermediateDirectories: true)
        let tmp = otaDir.appendingPathComponent("state.json.tmp")
        let data = try JSONEncoder().encode(state)
        do {
            guard FileManager.default.createFile(atPath: tmp.path, contents: nil) else {
                throw CocoaError(.fileWriteNoPermission)
            }
            let h = try FileHandle(forWritingTo: tmp)
            defer { try? h.close() }
            try h.write(contentsOf: data)
            try h.synchronize()
            guard rename(tmp.path, file.path) == 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
        } catch {
            try? FileManager.default.removeItem(at: tmp)
            throw error
        }
    }
}
