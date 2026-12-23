import Foundation

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

/// A refusal from the switch, with the rule that caused it when there is one.
public struct SwitchError: Error, Equatable {
  public let status: Int
  public let failure: Failure
}

/// The address a user typed, or nil when it cannot be one.
public func switchAddress(_ text: String) -> URL? {
  var text = text.trimmingCharacters(in: .whitespaces)
  while text.hasSuffix("/") { text.removeLast() }
  guard let url = URL(string: text), ["http", "https"].contains(url.scheme), url.host() != nil
  else { return nil }
  return url
}

/// Talks to the switch. Every change carries an idempotency key, so a repeat never pays twice.
public struct SwitchClient: Sendable {
  let baseURL: URL
  let token: String?
  let transport: any Transport

  public init(baseURL: URL, token: String? = nil) {
    self.init(baseURL: baseURL, token: token, transport: WebTransport())
  }

  init(baseURL: URL, token: String?, transport: any Transport) {
    self.baseURL = baseURL
    self.token = token
    self.transport = transport
  }

  public func with(token: String?) -> SwitchClient {
    SwitchClient(baseURL: baseURL, token: token, transport: transport)
  }

  public func get<Value: Decodable>(_ path: String) async throws -> Value {
    try read(try await exchange(request(path)))
  }

  /// Pass your own [key] to repeat a request safely after a timeout.
  @discardableResult
  public func post(
    _ path: String, _ body: [String: JSONValue] = [:], key: String = UUID().uuidString
  ) async throws -> Data {
    var request = request(path)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue(key, forHTTPHeaderField: "Idempotency-Key")
    request.httpBody = try JSONEncoder().encode(body)
    return try await exchange(request)
  }

  public func post<Value: Decodable>(
    _ path: String, _ body: [String: JSONValue], as type: Value.Type
  ) async throws -> Value {
    try read(try await post(path, body))
  }

  /// The notice that every answer carries while an experimental mode is on.
  func experimentalNotice() async throws -> String? {
    let (_, response) = try await transport.send(request("/healthz"))
    return response.value(forHTTPHeaderField: "Experimental-Notice")
  }

  /// Yields once when connected and again whenever something changed. Changes that come in quick
  /// succession are joined, because each one only means "read again". Ends when the connection does.
  func changes() -> AsyncThrowingStream<Void, any Error> {
    var request = request("/events/stream")
    request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
    let lines = transport.lines(request)
    return AsyncThrowingStream(bufferingPolicy: .bufferingNewest(1)) { changes in
      let reading = Task {
        do {
          for try await line in lines where line == ": connected" || line.hasPrefix("data:") {
            changes.yield()
          }
          changes.finish()
        } catch {
          changes.finish(throwing: error)
        }
      }
      changes.onTermination = { _ in reading.cancel() }
    }
  }

  private func request(_ path: String) -> URLRequest {
    var request = URLRequest(url: URL(string: baseURL.absoluteString + path)!)
    if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
    return request
  }

  private func exchange(_ request: URLRequest) async throws -> Data {
    let (data, response) = try await transport.send(request)
    guard response.statusCode >= 400 else { return data }
    struct Refusal: Decodable { let error: Failure }
    let failure =
      (try? decoder.decode(Refusal.self, from: data))?.error
      ?? Failure(
        code: "unknown", message: "The switch answered with HTTP \(response.statusCode).",
        ruleViolation: nil)
    throw SwitchError(status: response.statusCode, failure: failure)
  }

  private func read<Value: Decodable>(_ data: Data) throws -> Value {
    try decoder.decode(Value.self, from: data)
  }
}

/// A value in a request body.
public enum JSONValue: Encodable, Sendable, ExpressibleByStringLiteral, ExpressibleByIntegerLiteral
{
  case text(String)
  case number(Int)

  public init(stringLiteral value: String) { self = .text(value) }
  public init(integerLiteral value: Int) { self = .number(value) }

  public func encode(to encoder: any Encoder) throws {
    var container = encoder.singleValueContainer()
    switch self {
    case .text(let value): try container.encode(value)
    case .number(let value): try container.encode(value)
    }
  }
}

private let decoder: JSONDecoder = {
  let decoder = JSONDecoder()
  decoder.keyDecodingStrategy = .convertFromSnakeCase
  decoder.dateDecodingStrategy = .custom { decoder in
    let container = try decoder.singleValueContainer()
    let text = try container.decode(String.self)
    // The switch leaves out the fraction of a second when it is zero.
    for fraction in [true, false] {
      if let date = try? Date.ISO8601FormatStyle(includingFractionalSeconds: fraction).parse(text) {
        return date
      }
    }
    throw DecodingError.dataCorruptedError(in: container, debugDescription: "Not a time: \(text)")
  }
  return decoder
}()
