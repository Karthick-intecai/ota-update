import Foundation

struct HTTPError: Error, CustomStringConvertible { let description: String }

protocol HTTPFetcher {
    /// Small responses (manifest, fault point), fully buffered. Header names are lowercase.
    func get(_ url: URL, headers: [String: String]) throws -> (status: Int, headers: [String: String], body: Data)
    /// Streams the body into `file` as bytes arrive, so a killed download leaves a partial file.
    /// `decide(status, headers)` returns true to append, false to truncate first; it throws to refuse.
    func stream(_ url: URL, headers: [String: String], into file: URL,
                decide: @escaping (Int, [String: String]) throws -> Bool) throws -> Int
}

/// Synchronous URLSession wrapper; call off the main thread.
final class URLSessionFetcher: HTTPFetcher {
    private let configuration: URLSessionConfiguration
    init(configuration: URLSessionConfiguration = {
        let c = URLSessionConfiguration.ephemeral
        c.timeoutIntervalForRequest = 20
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        return c
    }()) { self.configuration = configuration }

    private static func lower(_ r: HTTPURLResponse) -> [String: String] {
        var h: [String: String] = [:]
        for (k, v) in r.allHeaderFields { h[String(describing: k).lowercased()] = String(describing: v) }
        return h
    }

    func get(_ url: URL, headers: [String: String]) throws -> (status: Int, headers: [String: String], body: Data) {
        var req = URLRequest(url: url)
        headers.forEach { req.setValue($1, forHTTPHeaderField: $0) }
        let session = URLSession(configuration: configuration)
        defer { session.finishTasksAndInvalidate() }
        let done = DispatchSemaphore(value: 0)
        var result: (Data?, URLResponse?, Error?)
        session.dataTask(with: req) { d, r, e in result = (d, r, e); done.signal() }.resume()
        done.wait()
        if let e = result.2 { throw e }
        guard let r = result.1 as? HTTPURLResponse else { throw HTTPError(description: "no HTTP response") }
        return (r.statusCode, Self.lower(r), result.0 ?? Data())
    }

    func stream(_ url: URL, headers: [String: String], into file: URL,
                decide: @escaping (Int, [String: String]) throws -> Bool) throws -> Int {
        var req = URLRequest(url: url)
        headers.forEach { req.setValue($1, forHTTPHeaderField: $0) }
        let delegate = StreamDelegate(file: file, decide: decide)
        let session = URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }
        session.dataTask(with: req).resume()
        delegate.done.wait()
        if let e = delegate.error { throw e }
        return delegate.status
    }
}

private final class StreamDelegate: NSObject, URLSessionDataDelegate {
    let file: URL
    let decide: (Int, [String: String]) throws -> Bool
    let done = DispatchSemaphore(value: 0)
    var status = 0
    var error: Error?
    private var handle: FileHandle?

    init(file: URL, decide: @escaping (Int, [String: String]) throws -> Bool) {
        self.file = file
        self.decide = decide
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        guard let r = response as? HTTPURLResponse else {
            error = HTTPError(description: "no HTTP response"); return completionHandler(.cancel)
        }
        status = r.statusCode
        var h: [String: String] = [:]
        for (k, v) in r.allHeaderFields { h[String(describing: k).lowercased()] = String(describing: v) }
        do {
            let append = try decide(r.statusCode, h)
            if !append || !FileManager.default.fileExists(atPath: file.path) {
                FileManager.default.createFile(atPath: file.path, contents: nil)
            }
            let fh = try FileHandle(forWritingTo: file)
            if append { try fh.seekToEnd() } else { try fh.truncate(atOffset: 0) }
            handle = fh
            completionHandler(.allow)
        } catch {
            self.error = error
            completionHandler(.cancel)
        }
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        do { try handle?.write(contentsOf: data) } catch { self.error = error; dataTask.cancel() }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        if self.error == nil, let error { self.error = error }
        try? handle?.synchronize()
        try? handle?.close()
        done.signal()
    }
}
