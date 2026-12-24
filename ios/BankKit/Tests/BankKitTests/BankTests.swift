import Foundation
import Testing

@testable import BankKit

#if canImport(CryptoKit)
  import CryptoKit
#else
  import Crypto
#endif

private let server = URL(string: "http://test")!

@MainActor
@Suite(.timeLimit(.minutes(1)))
struct BankTests {
  let fake = FakeSwitch()
  let bank: Bank

  init() {
    bank = Bank(client: SwitchClient(baseURL: server, token: nil, transport: fake))
  }

  private func signIn() async {
    await bank.signIn(server: server, vpa: "aditya@agentpe", pin: "1111")
  }

  /// Waits for something that another task brings about.
  private func until(_ isTrue: () -> Bool) async throws {
    for _ in 0..<500 {
      if isTrue() { return }
      try await Task.sleep(for: .milliseconds(10))
    }
    Issue.record("This did not happen in five seconds.")
  }

  @Test func signingInShowsTheAccount() async {
    fake["/me/blocks"].body =
      "[\(Sample.block()),\(Sample.block("requested")),\(Sample.block("revoked"))]"
    fake["/me/delegations"].body = "[\(Sample.delegation())]"
    fake["/me/approvals"].body = "[\(Sample.approval("pin")),\(Sample.approval("pin", "declined"))]"
    fake["/me/mandates"].body = "[\(Sample.mandate)]"
    fake["/me/transactions"].body = "[\(Sample.transaction("success"))]"
    #expect(!bank.isSignedIn)
    await signIn()
    #expect(bank.user?.name == "Aditya Testuser")
    #expect(bank.asks.map(\.id) == ["apr_1", "blk_1"])
    #expect(bank.grants.map(\.id) == ["blk_1", "del_1", "man_1"])
    #expect(bank.activity.count == 1)
    #expect(bank.failure == nil)
  }

  @Test func aWrongPINIsExplained() async {
    fake["/auth/sign-in"] = .init(
      status: 401, body: #"{"error":{"code":"wrong_pin","message":"Wrong PIN."}}"#)
    #expect(await bank.signIn(server: server, vpa: "aditya@agentpe", pin: "0") == false)
    #expect(bank.failure?.message == "Wrong PIN.")
    #expect(!bank.isSignedIn)
  }

  @Test func aPartialDelegationRequestIsApprovedWithThePIN() async throws {
    fake["/me/approvals"].body = "[\(Sample.approval("pin"))]"
    await signIn()
    let ask = try #require(bank.asks.first)
    fake["/me/approvals"].body = "[]"
    #expect(await bank.approve(ask, pin: "1111"))
    let sent = try #require(fake.changes.last)
    #expect(sent.path == "/circle/approvals/apr_1/approve")
    #expect(sent.body == ["pin": "1111"])
    #expect(sent.token == "Bearer session_1")
    #expect(sent.key != nil)
    #expect(bank.asks.isEmpty)
  }

  @Test func aTapSignsProofForThisPayeeAndAmountOnly() async throws {
    fake["/me/approvals"].body = "[\(Sample.approval("user_action"))]"
    await signIn()
    #expect(await bank.approve(try #require(bank.asks.first)))
    let registered = try #require(fake.changes.first { $0.path == "/me/device-keys" })
    let proof = try #require(fake.changes.last?.body["user_action_token"])
    #expect(fake.changes.last?.body["pin"] == nil)

    let parts = proof.split(separator: ".").map(String.init)
    let header = try json(parts[0])
    #expect(header["alg"] as? String == "ES256")
    #expect(header["kid"] as? String == "key_1")
    let claims = try json(parts[1])
    #expect(claims["aud"] as? String == "agentpe-switch")
    #expect(claims["sub"] as? String == "usr_aditya")
    #expect(claims["delegation_id"] as? String == "del_1")
    #expect(claims["payee_vpa"] as? String == "demo-grocer@agentpe")
    #expect(claims["max_amount_paise"] as? Int == 32_050)
    // The times follow the simulated clock, not the phone's.
    #expect(claims["iat"] as? Int == 1_768_026_600)
    #expect(claims["exp"] as? Int == 1_768_026_720)

    let point = try data(registered.body["x"]!) + data(registered.body["y"]!)
    let key = try P256.Signing.PublicKey(rawRepresentation: point)
    let signature = try P256.Signing.ECDSASignature(rawRepresentation: data(parts[2]))
    #expect(key.isValidSignature(signature, for: Data("\(parts[0]).\(parts[1])".utf8)))

    // The key is registered once, and every tap makes a new proof.
    #expect(await bank.approve(try #require(bank.asks.first)))
    #expect(fake.changes.filter { $0.path == "/me/device-keys" }.count == 1)
    #expect(fake.changes.last?.body["user_action_token"] != proof)
  }

  @Test func decliningNeedsNoPIN() async throws {
    fake["/me/blocks"].body = "[\(Sample.block("requested"))]"
    await signIn()
    await bank.decline(try #require(bank.asks.first))
    #expect(fake.changes.last?.path == "/reserve/blocks/blk_1/decline")
  }

  @Test func oneTapStopsABlock() async throws {
    fake["/me/blocks"].body = "[\(Sample.block())]"
    await signIn()
    let grant = try #require(bank.grants.first)
    fake["/me/blocks"].body = "[\(Sample.block("revoked"))]"
    #expect(await bank.stop(grant))
    #expect(fake.changes.last?.path == "/reserve/blocks/blk_1/revoke")
    #expect(bank.grants.isEmpty)
  }

  @Test func stoppingAutoPaySendsThePIN() async throws {
    fake["/me/mandates"].body = "[\(Sample.mandate)]"
    await signIn()
    await bank.stop(try #require(bank.grants.first), pin: "1111")
    #expect(fake.changes.last?.path == "/autopay/mandates/man_1/revoke")
    #expect(fake.changes.last?.body == ["pin": "1111"])
  }

  @Test func aRefusalIsShownWithItsRule() async throws {
    fake["/me/approvals"].body = "[\(Sample.approval("pin"))]"
    fake["/circle/approvals/apr_1/approve"] = .init(
      status: 422,
      body: """
        {"msg":"RespPay","result":"FAILURE","error":{"code":"rule_violation",
         "message":"Only ₹100 is left.","rule_violation":"circle.software.monthly_cap"}}
        """)
    await signIn()
    #expect(await bank.approve(try #require(bank.asks.first), pin: "1111") == false)
    #expect(bank.failure?.ruleViolation == "circle.software.monthly_cap")
    #expect(bank.asks.count == 1)
    bank.dismissFailure()
    #expect(bank.failure == nil)
  }

  @Test func changesArriveLiveAndSurviveALostConnection() async throws {
    await signIn()
    let following = Task { await bank.follow(retryAfter: .milliseconds(10)) }
    try await until { bank.isLive }
    fake["/me/transactions"].body = "[\(Sample.transaction("success"))]"
    fake.announce()
    try await until { bank.activity.count == 1 }

    // What happened while the connection was down shows up as soon as it is back.
    fake["/me/transactions"].body =
      "[\(Sample.transaction("failed")),\(Sample.transaction("success"))]"
    fake.disconnect()
    try await until { bank.activity.count == 2 && bank.isLive }
    #expect(fake.connections == 2)

    following.cancel()
    await following.value
    #expect(!bank.isLive)
  }

  @Test func anOlderReadNeverCoversANewerOne() async throws {
    await signIn()
    fake["/me/transactions"] = .init(body: "[]", after: .milliseconds(300))
    async let slow: Void = bank.refresh()
    try await Task.sleep(for: .milliseconds(100))
    fake["/me/transactions"] = .init(body: "[\(Sample.transaction("success"))]")
    await bank.refresh()
    await slow
    #expect(bank.activity.count == 1)
  }

  @Test func signingOutForgetsEverythingEvenDuringARead() async throws {
    fake["/me/blocks"].body = "[\(Sample.block())]"
    await signIn()
    let session = bank.session
    fake["/me"].after = .milliseconds(200)
    async let reading: Void = bank.refresh()
    try await Task.sleep(for: .milliseconds(50))
    bank.signOut()
    await reading
    #expect(!bank.isSignedIn)
    #expect(bank.grants.isEmpty)
    #expect(bank.session != session)
  }

  @Test func anEndedSessionSignsOut() async {
    await signIn()
    fake["/me"] = .init(status: 401, body: #"{"error":{"code":"unauthorized","message":"No."}}"#)
    await bank.refresh()
    #expect(!bank.isSignedIn)
  }

  @Test func theExperimentalNoticeShowsWhileTheSwitchSendsIt() async {
    let notice = "experimental, modelled from press reports; not an NPCI specification"
    fake["/healthz"].headers = ["Experimental-Notice": notice]
    // Also before anyone has signed in.
    await bank.refresh()
    #expect(bank.experimentalNotice == notice)
    fake["/healthz"].headers = [:]
    await bank.refresh()
    #expect(bank.experimentalNotice == nil)
  }

  private func data(_ text: String) throws -> Data {
    let plain = text.replacing("-", with: "+").replacing("_", with: "/")
    let padding = String(repeating: "=", count: (4 - plain.count % 4) % 4)
    return try #require(Data(base64Encoded: plain + padding))
  }

  private func json(_ part: String) throws -> [String: Any] {
    try #require(JSONSerialization.jsonObject(with: data(part)) as? [String: Any])
  }
}
