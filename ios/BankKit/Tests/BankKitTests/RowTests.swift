import Foundation
import Testing

@testable import BankKit

@Suite struct RowTests {
  private func read<Value: Decodable>(_ json: String) async throws -> Value {
    let fake = FakeSwitch()
    fake["/x"] = .init(body: json)
    return try await SwitchClient(baseURL: URL(string: "http://test")!, token: nil, transport: fake)
      .get("/x")
  }

  @Test(arguments: [
    (0, "₹0"), (29, "₹0.29"), (45_000, "₹450"), (45_050, "₹450.50"),
    (1_00_000_00, "₹1,00,000"), (12_34_567_89, "₹12,34,567.89"),
  ])
  func amountsAreExact(paise: Int, text: String) {
    #expect(rupees(paise) == text)
  }

  @Test func anAddressNeedsASchemeAndAHost() {
    #expect(switchAddress(" http://localhost:8080/ ")?.absoluteString == "http://localhost:8080")
    #expect(switchAddress("https://sandbox.example") != nil)
    for wrong in ["", "localhost:8080", "ftp://x", "http://"] {
      #expect(switchAddress(wrong) == nil, "\(wrong)")
    }
  }

  @Test func timesAreInIndia() {
    #expect(shortTime(Date(timeIntervalSince1970: 1_768_026_600)) == "10 Jan, 12:00")
    #expect(shortTime(Date(timeIntervalSince1970: 1_768_069_800)) == "11 Jan, 00:00")
  }

  @Test func aBlockRequestNeedsThePIN() async throws {
    let ask = Ask(try await read(Sample.block("requested", used: 0)) as Block)
    #expect(ask.title == "Aditya's helper wants to set aside ₹2,000 for Demo Grocer")
    #expect(ask.detail.contains("for 7 days without asking again"))
    #expect(ask.note == "Weekly groceries")
    #expect(ask.until == "Answer by 17 Jan, 12:00 IST")
    #expect(ask.needsPin)
  }

  @Test func onlyAPartialDelegationNeedsThePIN() async throws {
    let person = Ask(try await read(Sample.approval("pin")) as Approval)
    let software = Ask(try await read(Sample.approval("user_action")) as Approval)
    #expect(person.title == "Aditya's helper wants to pay ₹320.50 to Demo Grocer")
    #expect(person.needsPin)
    #expect(!software.needsPin)
  }

  @Test func grantsSayWhatTheyAllow() async throws {
    let block = Grant(try await read(Sample.block()) as Block)
    #expect(block.usage == "₹450 spent, ₹1,550 left of ₹2,000")
    #expect(block.used == 0.225)
    #expect(!block.needsPin)

    let agent = Grant(try await read(Sample.delegation()) as Delegation)
    #expect(agent.title == "Aditya's helper (AI agent)")
    #expect(agent.detail == "Can pay shops up to ₹5,000 at a time, after you tap approve.")
    #expect(agent.usage == "₹3,000 of ₹15,000 this month")
    #expect(agent.needsPin)

    let person = Grant(
      try await read(Sample.delegation(mode: "partial", type: "person", monthly: nil))
        as Delegation)
    #expect(person.detail == "Can ask. You approve every payment with your PIN.")
    #expect(person.used == nil)
    #expect(!person.needsPin)

    let mandate = Grant(try await read(Sample.mandate) as Mandate)
    #expect(mandate.detail == "₹999 monthly, never more than ₹1,200. Next on 1 Feb, 09:00 IST.")
    #expect(mandate.needsPin)
  }

  @Test func activityShowsWhichWayMoneyWent() async throws {
    func row(_ status: String, payer: String = "aditya@agentpe") async throws -> ActivityRow {
      ActivityRow(try await read(Sample.transaction(status, payer: payer)), for: "aditya@agentpe")
    }
    let paid = try await row("success")
    #expect(paid.amount == "−₹450")
    #expect(paid.title == "demo-grocer@agentpe")
    #expect(paid.detail == "Block debit, 10 Jan, 12:00")
    #expect(try await row("late_success", payer: "aditya2@agentpe").amount == "+₹450")
    // Nothing moved, so there is no plus or minus.
    let refused = try await row("failed")
    #expect(refused.amount == "₹450")
    #expect(refused.tone == .bad)
    #expect(refused.failure?.ruleViolation == "reserve.block.user_revocable")
    #expect(try await row("something_new").tone == .waiting)
  }
}
