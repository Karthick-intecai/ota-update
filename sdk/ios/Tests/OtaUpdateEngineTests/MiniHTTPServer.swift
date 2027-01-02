import Foundation
import Network

/// A tiny real HTTP server on 127.0.0.1 for tests that need real socket behaviour (a connection
/// dropped mid-body), which URLProtocol stubs can't reproduce: URLSession buffers stubbed data.
final class MiniHTTPServer {
    private let listener: NWListener
    private let queue = DispatchQueue(label: "mini-http")
    let port: UInt16

    /// Each request gets `headers` (status line included) and the first `sendBytes` of `body`, then the socket closes.
    init(statusLine: String = "HTTP/1.1 200 OK", body: Data, sendBytes: Int) throws {
        listener = try NWListener(using: .tcp, on: .any)
        let ready = DispatchSemaphore(value: 0)
        listener.stateUpdateHandler = { if case .ready = $0 { ready.signal() } }
        listener.newConnectionHandler = { [queue] conn in
            conn.start(queue: queue)
            conn.receive(minimumIncompleteLength: 1, maximumLength: 65536) { _, _, _, _ in
                let head = "\(statusLine)\r\nContent-Length: \(body.count)\r\nConnection: close\r\n\r\n"
                conn.send(content: Data(head.utf8) + body.prefix(sendBytes), completion: .contentProcessed { _ in
                    queue.asyncAfter(deadline: .now() + 0.3) { conn.cancel() }
                })
            }
        }
        listener.start(queue: queue)
        _ = ready.wait(timeout: .now() + 5)
        port = listener.port!.rawValue
    }

    var baseURL: URL { URL(string: "http://127.0.0.1:\(port)")! }
    func stop() { listener.cancel() }
}
