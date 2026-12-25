import Foundation
import Testing

@testable import BankKit

/// Runs against a real switch when BANK_SWITCH_URL names one, such as http://localhost:8080.
/// It resets that sandbox before every test.
private let address = ProcessInfo.processInfo.environment["BANK_SWITCH_URL"].flatMap(URL.init)

@MainActor
@Suite(.enabled(if: address != nil), .serialized, .timeLimit(.minutes(1)))
struct LiveSwitchTests {
  let bank: Bank
  let open: SwitchClient
  var agent: SwitchClient { open.with(token: "agent_sandbox_aditya") }

  init() async throws {
    let server = try #require(address)
    bank = Bank(server: server)
    open = SwitchClient(baseURL: server)
    try await open.with(token: "sandbox-admin").post("/sim/reset")
    await bank.signIn(server: server, vpa: "aditya@agentpe", pin: "1111")
    try #require(bank.isSignedIn)
  }

  private func until(_ isTrue: () -> Bool) async throws {
    for _ in 0..<1000 {
      if isTrue() { return }
      try await Task.sleep(for: .milliseconds(10))
    }
    Issue.record("This did not happen in ten seconds.")
  }

  private struct Made: Decodable, Sendable { let id: String }

  /// Buys something every moment until the switch refuses. Returns how often it paid, and why it
  /// had to stop.
  nonisolated private func shop(from block: String, as agent: SwitchClient) async throws -> (
    Int, Failure
  ) {
    for paid in 0..<100 {
      do {
        try await agent.post(
          "/reserve/blocks/\(block)/debits",
          ["payee_vpa": "demo-grocer@agentpe", "amount_paise": 10_00])
      } catch let error as SwitchError {
        return (paid, error.failure)
      }
      try await Task.sleep(for: .milliseconds(50))
    }
    return (100, Failure(code: "never_refused", message: "", ruleViolation: nil))
  }

  @Test func stoppingABlockWhileTheAgentShopsStopsItsNextDebit() async throws {
    let following = Task { await bank.follow() }
    defer { following.cancel() }
    try await until { bank.isLive }

    let block = try await agent.post(
      "/reserve/block-requests",
      [
        "merchant_vpa": "demo-grocer@agentpe", "amount_paise": 2000_00, "valid_days": 7,
        "note": "Weekly groceries",
      ], as: Made.self)
    try await until { bank.asks.count == 1 }
    let ask = try #require(bank.asks.first)
    #expect(ask.note == "Weekly groceries")
    #expect(await bank.approve(ask, pin: "0000") == false)
    #expect(await bank.approve(ask, pin: "1111"))
    let grant = try #require(bank.grants.first)

    async let shopping = shop(from: block.id, as: agent)
    // Its debits arrive by themselves.
    try await until { bank.activity.count >= 3 }
    #expect(await bank.stop(grant))
    let (paid, refusal) = try await shopping
    #expect(paid >= 3)
    #expect(refusal.ruleViolation == "reserve.block.user_revocable")
    try await until { bank.activity.first?.tone == .bad }
    #expect(bank.activity.count == paid + 1)
    #expect(bank.grants.isEmpty)
    #expect(bank.user?.blockedPaise == 0)
    #expect(bank.user?.availablePaise == 50_000_00 - paid * 10_00)
  }

  @Test func theSwitchAcceptsTheProofOfATap() async throws {
    let link = try await user().post(
      "/circle/delegations",
      ["secondary_type": "ai", "secondary": "agt_aditya-helper", "mode": "full", "pin": "1111"],
      as: Made.self)
    try await agent.post(
      "/circle/delegations/\(link.id)/action-requests",
      ["payee_vpa": "demo-grocer@agentpe", "amount_paise": 320_50])
    await bank.refresh()
    let ask = try #require(bank.asks.first)
    #expect(!ask.needsPin)
    #expect(await bank.approve(ask))
    #expect(bank.activity.first?.amount == "−₹320.50")
    #expect(bank.activity.first?.status == "Success")
    #expect(bank.asks.isEmpty)
    let grant = try #require(bank.grants.first)
    #expect(await !bank.stop(grant, pin: "0000"))
    #expect(await bank.stop(grant, pin: "1111"))
    #expect(bank.grants.isEmpty)
  }

  @Test func aPersonsRequestIsApprovedWithThePIN() async throws {
    let link = try await user().post(
      "/circle/delegations",
      [
        "secondary_type": "person", "secondary": "aditya2@agentpe", "mode": "partial",
        "pin": "1111",
      ],
      as: Made.self)
    let aditya2 = try await open.post(
      "/auth/sign-in", ["vpa": "aditya2@agentpe", "pin": "2222"], as: SignedIn.self)
    try await open.with(token: aditya2.token).post(
      "/circle/delegations/\(link.id)/payments",
      ["payee_vpa": "other-shop@agentpe", "amount_paise": 150_00, "note": "Bus pass"])
    await bank.refresh()
    let ask = try #require(bank.asks.first)
    #expect(ask.needsPin)
    #expect(await bank.approve(ask, pin: "1111"))
    #expect(bank.activity.first?.detail.hasPrefix("Delegated, approved with PIN") == true)
  }

  @Test func autoPayIsStoppedWithThePIN() async throws {
    let clock: SimulatedClock = try await open.get("/sim/clock")
    func day(_ days: Double) -> JSONValue {
      .text(String(clock.now.addingTimeInterval(days * 86_400).ISO8601Format().prefix(10)))
    }
    try await user().post(
      "/autopay/mandates",
      [
        "merchant_vpa": "test-insurer@agentpe", "max_amount_paise": 1200_00,
        "frequency": "monthly", "start_date": day(5), "end_date": day(300), "pin": "1111",
      ])
    await bank.refresh()
    let mandate = try #require(bank.grants.first)
    #expect(await bank.stop(mandate) == false)
    #expect(await bank.stop(mandate, pin: "1111"))
    #expect(bank.grants.isEmpty)
  }

  /// Aditya, for what the app itself cannot do, such as linking someone.
  private func user() async throws -> SwitchClient {
    let body: [String: JSONValue] = ["vpa": "aditya@agentpe", "pin": "1111"]
    let answer = try await open.post("/auth/sign-in", body, as: SignedIn.self)
    return open.with(token: answer.token)
  }
}
