import Foundation
import zlib

public struct IngestResponse { public var code: Int; public var headers: [String: String] }

public protocol IngestHTTP {
    func post(url: URL, headers: [String: String], body: Data) throws -> IngestResponse
}

/// Synchronous POST on the caller's (background) queue.
public final class URLSessionIngestHTTP: IngestHTTP {
    public init() {}
    public func post(url: URL, headers: [String: String], body: Data) throws -> IngestResponse {
        var req = URLRequest(url: url, timeoutInterval: 30)
        req.httpMethod = "POST"
        headers.forEach { req.setValue($1, forHTTPHeaderField: $0) }
        req.httpBody = body
        let done = DispatchSemaphore(value: 0)
        var result: Result<IngestResponse, Error> = .failure(URLError(.unknown))
        URLSession.shared.dataTask(with: req) { _, response, error in
            if let error { result = .failure(error) } else if let h = response as? HTTPURLResponse {
                var headers: [String: String] = [:]
                for (k, v) in h.allHeaderFields { headers[String(describing: k).lowercased()] = String(describing: v) }
                result = .success(IngestResponse(code: h.statusCode, headers: headers))
            }
            done.signal()
        }.resume()
        done.wait()
        return try result.get()
    }
}

/// Sends queued reports as gzip envelopes of up to 100 reports and about 900 KB: 200 removes, 413
/// halves the next batch (one report alone that is too large is dropped), 400 drops the batch (a
/// malformed envelope; the server drops a bad report on its own), 401 stops for this launch, 429/503 waits Retry-After, other failures back off from 30 s doubling to 1 h.
public final class Sender {
    private let config: ObsConfig, queue: DiskQueue, http: IngestHTTP, now: () -> Int64
    public private(set) var stopped = false
    public private(set) var nextAttemptAt: Int64 = 0
    private var backoffMs: Int64 = 0
    private var maxBatch = 100
    /// Raw JSON per envelope; gzip keeps it well under the server's 1 MB as sent.
    static let maxBatchChars = 900_000
    private let lock = NSLock()

    public init(config: ObsConfig, queue: DiskQueue, http: IngestHTTP = URLSessionIngestHTTP(), now: @escaping () -> Int64 = Time.nowMs) {
        self.config = config; self.queue = queue; self.http = http; self.now = now
    }

    /// The oldest reports that fit in one envelope (always at least one).
    private func byBytes(_ entries: [DiskQueue.Entry]) -> [DiskQueue.Entry] {
        var total = 0
        var out: [DiskQueue.Entry] = []
        for e in entries {
            total += e.json.utf8.count
            if total > Sender.maxBatchChars && !out.isEmpty { break }
            out.append(e)
        }
        return out
    }

    @discardableResult
    public func flush() -> Bool {
        lock.lock(); defer { lock.unlock() }
        if stopped || now() < nextAttemptAt { return false }
        let batch = byBytes(queue.batch(max: maxBatch))
        if batch.isEmpty { return false }
        let events = batch.compactMap { (try? JSONSerialization.jsonObject(with: Data($0.json.utf8))) }
        let envelope: [String: Any] = ["sdk": ["name": "ota-observability", "version": "0.0.0"], "sentAt": Time.iso(now()), "events": events]
        guard let json = try? JSONSerialization.data(withJSONObject: envelope), let body = Gzip.compress(json) else { return false }
        let res: IngestResponse
        do {
            res = try http.post(url: config.envelopeURL,
                                headers: ["content-type": "application/json", "content-encoding": "gzip", "x-ota-ingest-key": config.ingestKey],
                                body: body)
        } catch {
            backOff(); return false
        }
        switch res.code {
        case 200..<300: queue.remove(batch); backoffMs = 0; maxBatch = min(100, maxBatch * 2); return true
        case 413: if batch.count > 1 { maxBatch = batch.count / 2 } else { queue.remove(batch) }
        case 400: queue.remove(batch)
        case 401: stopped = true
        case 429, 503: nextAttemptAt = now() + (Int64(res.headers["retry-after"]?.trimmingCharacters(in: .whitespaces) ?? "") ?? 60) * 1000
        default: backOff()
        }
        return false
    }

    private func backOff() {
        backoffMs = backoffMs == 0 ? 30_000 : min(backoffMs * 2, 3_600_000)
        nextAttemptAt = now() + backoffMs
    }
}

enum Gzip {
    static func compress(_ data: Data) -> Data? {
        var stream = z_stream()
        guard deflateInit2_(&stream, Z_DEFAULT_COMPRESSION, Z_DEFLATED, 15 + 16, 8, Z_DEFAULT_STRATEGY,
                            ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size)) == Z_OK else { return nil }
        defer { deflateEnd(&stream) }
        var out = Data(count: Int(deflateBound(&stream, UInt(data.count))) + 32)
        let written: Int? = data.withUnsafeBytes { (src: UnsafeRawBufferPointer) in
            out.withUnsafeMutableBytes { (dst: UnsafeMutableRawBufferPointer) in
                stream.next_in = UnsafeMutablePointer(mutating: src.bindMemory(to: Bytef.self).baseAddress)
                stream.avail_in = uInt(data.count)
                stream.next_out = dst.bindMemory(to: Bytef.self).baseAddress
                stream.avail_out = uInt(dst.count)
                return deflate(&stream, Z_FINISH) == Z_STREAM_END ? Int(stream.total_out) : nil
            }
        }
        guard let written else { return nil }
        return out.prefix(written)
    }
}
