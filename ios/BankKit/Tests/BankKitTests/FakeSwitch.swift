import Foundation
import Synchronization

@testable import BankKit

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

/// Answers in place of the switch, and remembers what it was asked.
final class FakeSwitch: Transport {
  struct Answer: Sendable {
    var status = 200
    var body = "[]"
    var headers: [String: String] = [:]
    var after: Duration = .zero
  }
  struct Call: Sendable {
    let method: String
    let path: String
    let token: String?
    let key: String?
    let body: [String: String]
  }
  private struct State {
    var answers: [String: Answer] = [
      "/healthz": Answer(body: #"{"status":"ok"}"#),
      "/me": Answer(body: Sample.user),
      "/auth/sign-in": Answer(body: #"{"token":"session_1","user":\#(Sample.user)}"#),
      "/sim/clock": Answer(body: #"{"now":"2026-01-10T06:30:00Z","frozen":true}"#),
      "/me/device-keys": Answer(status: 201, body: #"{"id":"key_1"}"#),
    ]
    var calls: [Call] = []
    var streams: [AsyncThrowingStream<String, any Error>.Continuation] = []
  }
  private let state = Mutex(State())

  subscript(path: String) -> Answer {
    get { state.withLock { $0.answers[path] ?? Answer() } }
    set { state.withLock { $0.answers[path] = newValue } }
  }
  /// The changes the app asked for, without the many reads.
  var changes: [Call] { state.withLock { $0.calls.filter { $0.method == "POST" } } }
  var connections: Int { state.withLock { $0.streams.count } }

  func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    let url = request.url!
    let body = request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) }
    let call = Call(
      method: request.httpMethod ?? "GET", path: url.path,
      token: request.value(forHTTPHeaderField: "Authorization"),
      key: request.value(forHTTPHeaderField: "Idempotency-Key"),
      body: (body as? [String: Any] ?? [:]).mapValues { "\($0)" })
    let answer = state.withLock {
      $0.calls.append(call)
      return $0.answers[url.path] ?? Answer()
    }
    try await Task.sleep(for: answer.after)
    let response = HTTPURLResponse(
      url: url, statusCode: answer.status, httpVersion: nil, headerFields: answer.headers)!
    return (Data(answer.body.utf8), response)
  }

  func lines(_ request: URLRequest) -> AsyncThrowingStream<String, any Error> {
    AsyncThrowingStream { stream in
      state.withLock { $0.streams.append(stream) }
      stream.yield(": connected")
    }
  }

  /// Something changed in the switch.
  func announce() {
    _ = state.withLock { $0.streams.last?.yield(#"data: {"id":1}"#) }
  }

  func disconnect() {
    state.withLock { $0.streams.last?.finish(throwing: URLError(.networkConnectionLost)) }
  }
}

enum Sample {
  static let user = """
    {"id":"usr_aditya","name":"Aditya Testuser","vpa":"aditya@agentpe","mobile":"0000000001",
     "bank":"Banyan Test Bank","available_paise":4800000,"blocked_paise":200000}
    """

  static func block(_ status: String = "active", used: Int = 45_000) -> String {
    """
    {"id":"blk_1","status":"\(status)","merchant_name":"Demo Grocer","amount_paise":200000,
     "used_paise":\(used),"remaining_paise":\(200_000 - used),"valid_days":7,
     "requester_name":"Aditya's helper","note":"Weekly groceries",
     "expires_at":"2026-01-17T06:30:00.250Z"}
    """
  }

  static func approval(_ kind: String, _ status: String = "pending") -> String {
    """
    {"id":"apr_1","kind":"\(kind)","status":"\(status)","delegation_id":"del_1",
     "secondary_name":"Aditya's helper","payee_vpa":"demo-grocer@agentpe",
     "payee_name":"Demo Grocer","amount_paise":32050,"expires_at":"2026-01-10T06:40:00Z"}
    """
  }

  static func delegation(mode: String = "full", type: String = "ai", monthly: Int? = 1_500_000)
    -> String
  {
    """
    {"id":"del_1","status":"active","secondary_type":"\(type)","secondary_name":"Aditya's helper",
     "mode":"\(mode)","needs_user_action":\(type != "person"),"per_txn_limit_paise":500000,
     \(monthly.map { "\"monthly_limit_paise\":\($0)," } ?? "")"used_this_month_paise":300000}
    """
  }

  static let mandate = """
    {"id":"man_1","status":"active","merchant_name":"Test Insurer","max_amount_paise":120000,
     "next_amount_paise":99900,"frequency":"monthly","next_due_at":"2026-02-01T03:30:00Z"}
    """

  static func transaction(_ status: String, payer: String = "aditya@agentpe") -> String {
    """
    {"id":"txn_\(status)","kind":"reserve_debit","status":"\(status)","amount_paise":45000,
     "payer_vpa":"\(payer)","payee_vpa":"demo-grocer@agentpe","created_at":"2026-01-10T06:30:00Z"
     \(status == "failed" ? #","failure":{"code":"revoked","message":"The user revoked this block.","rule_violation":"reserve.block.user_revocable"}"# : "")}
    """
  }
}
