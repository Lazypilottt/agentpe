import Foundation

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

/// The network, so that tests can put something else in its place.
protocol Transport: Sendable {
  func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse)
  /// The lines of an answer that never ends, as they arrive.
  func lines(_ request: URLRequest) -> AsyncThrowingStream<String, any Error>
}

struct WebTransport: Transport {
  func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    #if canImport(FoundationNetworking)
      // On Linux, cancelling a request just as it ends can hang the process. A task of its own is
      // never cancelled.
      let (data, response) = try await Task { try await URLSession.shared.data(for: request) }.value
    #else
      let (data, response) = try await URLSession.shared.data(for: request)
    #endif
    guard let response = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
    return (data, response)
  }

  func lines(_ request: URLRequest) -> AsyncThrowingStream<String, any Error> {
    AsyncThrowingStream { lines in
      let session = URLSession(
        configuration: .ephemeral, delegate: LineReader(lines), delegateQueue: nil)
      let task = session.dataTask(with: request)
      lines.onTermination = { _ in session.invalidateAndCancel() }
      task.resume()
    }
  }
}

/// Cuts an answer into lines. A delegate, because `URLSession.bytes` does not exist on Linux.
/// The session calls it from one queue, one call at a time.
private final class LineReader: NSObject, URLSessionDataDelegate, @unchecked Sendable {
  private let lines: AsyncThrowingStream<String, any Error>.Continuation
  private var unfinished = Data()

  init(_ lines: AsyncThrowingStream<String, any Error>.Continuation) {
    self.lines = lines
  }

  func urlSession(
    _ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
    completionHandler: @escaping @Sendable (URLSession.ResponseDisposition) -> Void
  ) {
    let accepted = (response as? HTTPURLResponse)?.statusCode == 200
    completionHandler(accepted ? .allow : .cancel)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    unfinished.append(data)
    while let end = unfinished.firstIndex(of: UInt8(ascii: "\n")) {
      var line = unfinished[unfinished.startIndex..<end]
      if line.last == UInt8(ascii: "\r") { line = line.dropLast() }
      lines.yield(String(decoding: line, as: UTF8.self))
      unfinished = Data(unfinished[(end + 1)...])
    }
  }

  func urlSession(
    _ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?
  ) {
    lines.finish(throwing: error)
    session.finishTasksAndInvalidate()
  }
}
