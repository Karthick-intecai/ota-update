import CryptoKit
import Foundation
@testable import OtaUpdateEngine

/// A queue of canned responses served through URLProtocol (no network).
final class StubProtocol: URLProtocol {
    struct Canned {
        var status = 200
        var headers: [String: String] = [:]
        var body = Data()
        var failAfterBytes: Int?  // send this many bytes, then fail the connection
    }

    static var queue: [Canned] = []
    static var requests: [URLRequest] = []
    static let lock = NSLock()

    static func reset() { lock.lock(); queue = []; requests = []; lock.unlock() }
    static func enqueue(_ c: Canned) { lock.lock(); queue.append(c); lock.unlock() }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.lock.lock()
        Self.requests.append(request)
        let c = Self.queue.isEmpty ? Canned(status: 599) : Self.queue.removeFirst()
        Self.lock.unlock()
        var headers = c.headers
        headers["Content-Length"] = headers["Content-Length"] ?? String(c.body.count)
        let resp = HTTPURLResponse(url: request.url!, statusCode: c.status, httpVersion: "HTTP/1.1", headerFields: headers)!
        client?.urlProtocol(self, didReceive: resp, cacheStoragePolicy: .notAllowed)
        if let n = c.failAfterBytes {
            client?.urlProtocol(self, didLoad: c.body.prefix(n))
            // A real connection drops some time after the last bytes; failing in the same instant
            // lets URLSession discard the undelivered buffer.
            DispatchQueue.global().asyncAfter(deadline: .now() + 0.3) {
                self.client?.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost))
            }
            return
        }
        client?.urlProtocol(self, didLoad: c.body)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}

    static func config() -> URLSessionConfiguration {
        let c = URLSessionConfiguration.ephemeral
        c.protocolClasses = [StubProtocol.self]
        return c
    }
}

enum TestSigner {
    static let key = try! Curve25519.Signing.PrivateKey(rawRepresentation: Data(repeating: 0xa1, count: 32))
    static var publicKey: Data { key.publicKey.rawRepresentation }

    static func sign(_ d: Data) -> Data { try! key.signature(for: d) }

    static func sha256(_ d: Data) -> String { SHA256.hash(data: d).map { String(format: "%02x", $0) }.joined() }

    static func manifestJson(id: String, createdAt: String, files: [(String, Data)],
                             platform: String = "ios", runtime: String = "1.0.0", sequence: Int64 = 5,
                             urlFor: (String) -> String = { "http://unused.invalid/\($0)" }) -> Data {
        func f(_ p: (String, Data)) -> [String: Any] {
            let sha = sha256(p.1)
            return ["path": p.0, "sha256": sha, "size": p.1.count, "url": urlFor(sha)]
        }
        let o: [String: Any] = ["id": id, "createdAt": createdAt, "runtimeVersion": runtime, "platform": platform,
                                "sequence": sequence, "launchAsset": f(files[0]), "assets": files.dropFirst().map(f)]
        return try! JSONSerialization.data(withJSONObject: o, options: [.sortedKeys])
    }

    static func rollbackJson(sequence: Int64 = 6, platform: String = "ios", runtime: String = "1.0.0") -> Data {
        let o: [String: Any] = ["type": "rollBackToEmbedded", "id": "33333333-3333-4333-8333-333333333333",
                                "sequence": sequence, "commitTime": "2026-12-09T00:00:00.000Z",
                                "runtimeVersion": runtime, "platform": platform]
        return try! JSONSerialization.data(withJSONObject: o, options: [.sortedKeys])
    }

    static func envelope(_ kind: String, _ payload: Data, signature: Data? = nil,
                         keyCertificate: (payload: Data, signature: Data)? = nil) -> StubProtocol.Canned {
        var o: [String: Any] = ["kind": kind, "payload": payload.base64EncodedString(),
                                "signature": (signature ?? sign(payload)).base64EncodedString(), "keyId": "main"]
        if let c = keyCertificate {
            o["keyCertificate"] = ["payload": c.payload.base64EncodedString(), "signature": c.signature.base64EncodedString()]
        }
        return StubProtocol.Canned(body: try! JSONSerialization.data(withJSONObject: o))
    }
}

func tempDir() -> URL {
    let d = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try! FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
    return d
}
