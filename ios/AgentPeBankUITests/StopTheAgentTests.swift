import BankKit
import XCTest

/// Drives the app against a running sandbox, and plays the demo agent through its own token.
/// The sandbox is reset first. Its address comes from SWITCH_URL, or is http://localhost:8080.
/// Each screen is kept as a picture in the test's results.
final class StopTheAgentTests: XCTestCase {
  private let address =
    ProcessInfo.processInfo.environment["SWITCH_URL"] ?? "http://localhost:8080"

  private struct Made: Decodable, Sendable { let id: String }

  override func setUp() {
    continueAfterFailure = false
  }

  @MainActor
  func testStoppingABlockWhileTheAgentShopsStopsItsNextDebit() async throws {
    let open = SwitchClient(baseURL: try XCTUnwrap(switchAddress(address)))
    let agent = open.with(token: "agent_sandbox_asha")
    try await open.with(token: "sandbox-admin").post("/sim/reset")

    let app = XCUIApplication()
    app.launchArguments = ["-server", address]
    app.launch()
    let notice = app.staticTexts[
      "Test money only. Independent simulator, not affiliated with NPCI or any bank."]
    XCTAssertTrue(notice.waitForExistence(timeout: 10))
    keep("1 Sign in")
    type(pin: "1111", in: app)
    app.buttons["Sign in"].tap()
    XCTAssertTrue(app.staticTexts["Nothing needs your approval."].waitForExistence(timeout: 10))
    XCTAssertTrue(notice.exists)
    keep("2 Nothing waiting")

    // The agent asks, and the user approves in the app.
    let block = try await agent.post(
      "/reserve/block-requests",
      ["merchant_vpa": "demo-grocer@agentpe", "amount_paise": 2000_00, "valid_days": 7],
      as: Made.self)
    let approve = app.buttons["Approve"]
    XCTAssertTrue(approve.waitForExistence(timeout: 10))
    keep("3 The agent asks")
    approve.tap()
    type(pin: "1111", in: app)
    keep("4 Approve with the PIN")
    app.buttons["Approve ₹2,000"].tap()
    let stop = app.buttons["Stop: Set aside for Demo Grocer"]
    XCTAssertTrue(stop.waitForExistence(timeout: 10))

    // The agent shops, a debit every half second, until the switch refuses.
    let shopping = Task.detached { () -> Failure? in
      for _ in 0..<120 {
        do {
          try await agent.post(
            "/reserve/blocks/\(block.id)/debits",
            ["payee_vpa": "demo-grocer@agentpe", "amount_paise": 10_00])
        } catch let error as SwitchError {
          return error.failure
        }
        try await Task.sleep(for: .milliseconds(500))
      }
      return nil
    }
    // Its debits arrive in the app by themselves.
    let spent = app.staticTexts.matching(
      NSPredicate(format: "label CONTAINS ' spent, ' AND NOT label BEGINSWITH '₹0 '"))
    XCTAssertTrue(spent.firstMatch.waitForExistence(timeout: 20))
    keep("5 The agent shops")

    stop.tap()
    let refusal = try await shopping.value
    XCTAssertEqual(refusal?.ruleViolation, "reserve.block.user_revocable")
    XCTAssertTrue(stop.waitForNonExistence(timeout: 10))
    keep("6 Stopped")
    XCUIDevice.shared.appearance = .dark
    try await Task.sleep(for: .seconds(2))
    keep("7 Stopped, dark")
    XCUIDevice.shared.appearance = .light
  }

  @MainActor
  private func keep(_ name: String) {
    let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    picture.name = name
    picture.lifetime = .keepAlways
    add(picture)
  }

  @MainActor
  private func type(pin: String, in app: XCUIApplication) {
    let field = app.secureTextFields["Test PIN"].firstMatch
    XCTAssertTrue(field.waitForExistence(timeout: 10))
    field.tap()
    field.typeText(pin)
  }
}
