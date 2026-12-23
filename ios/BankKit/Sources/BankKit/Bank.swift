import Foundation
import Observation

/// Everything the app knows: who is signed in, what waits for them, what they have allowed and
/// what happened. It reads again whenever the switch reports a change.
@MainActor
@Observable
public final class Bank {
  public private(set) var user: User?
  public private(set) var asks: [Ask] = []
  public private(set) var grants: [Grant] = []
  public private(set) var activity: [ActivityRow] = []
  /// Whether changes arrive as they happen.
  public private(set) var isLive = false
  /// Shown on every screen while the switch runs an experimental mode.
  public private(set) var experimentalNotice: String?
  /// Why the last thing the user tried did not work.
  public private(set) var failure: Failure?
  /// Changes when the user signs in or out. A screen starts `follow()` again when it does.
  public private(set) var session = UUID()

  private var client: SwitchClient
  private var signer: UserActionSigner?
  private var reads = 0
  private var shown = 0

  public convenience init(server: URL) {
    self.init(client: SwitchClient(baseURL: server))
  }

  init(client: SwitchClient) {
    self.client = client
  }

  public var isSignedIn: Bool { user != nil }

  @discardableResult
  public func signIn(server: URL, vpa: String, pin: String) async -> Bool {
    let open = SwitchClient(baseURL: server, token: nil, transport: client.transport)
    return await attempt {
      let body: [String: JSONValue] = ["vpa": .text(vpa), "pin": .text(pin)]
      let answer = try await open.post("/auth/sign-in", body, as: SignedIn.self)
      client = open.with(token: answer.token)
      signer = UserActionSigner(client: client, userId: answer.user.id)
      user = answer.user
      session = UUID()
    }
  }

  public func signOut() {
    client = client.with(token: nil)
    signer = nil
    (user, asks, grants, activity) = (nil, [], [], [])
    session = UUID()
  }

  /// Keeps one connection to the switch open and shows every change, until the task is cancelled.
  public func follow(retryAfter pause: Duration = .seconds(1)) async {
    defer { isLive = false }
    while !Task.isCancelled {
      do {
        for try await _ in client.changes() {
          isLive = true
          await refresh()
        }
      } catch {
        // Lost, or refused. The next round says whether the switch is back.
      }
      isLive = false
      try? await Task.sleep(for: pause)
    }
  }

  public func refresh() async {
    reads += 1
    let (read, session, client) = (reads, session, client)
    do {
      let notice = try await client.experimentalNotice()
      let account = client.token == nil ? nil : try await Account.read(client)
      // A slower, older read must not cover a newer one, or show the last user's money.
      guard read > shown, session == self.session else { return }
      shown = read
      experimentalNotice = notice
      guard let account else { return }
      user = account.user
      asks = account.asks
      grants = account.grants
      activity = account.activity
    } catch let error as SwitchError where error.status == 401 {
      if session == self.session { signOut() }
    } catch {
      // `isLive` already tells the user, and the next change reads again.
    }
  }

  /// Returns false when the switch refused, with the reason in `failure`.
  @discardableResult
  public func approve(_ ask: Ask, pin: String = "") async -> Bool {
    await attempt {
      var proof: [String: JSONValue] = ["pin": .text(pin)]
      if case .approval(let approval) = ask.source, !ask.needsPin, let signer {
        proof = ["user_action_token": .text(try await signer.sign(approval))]
      }
      try await client.post("\(ask.path)/approve", proof)
    }
  }

  @discardableResult
  public func decline(_ ask: Ask) async -> Bool {
    await attempt { try await client.post("\(ask.path)/decline") }
  }

  /// Takes a permission back. The agent's next payment is refused.
  @discardableResult
  public func stop(_ grant: Grant, pin: String = "") async -> Bool {
    await attempt {
      try await client.post("\(grant.path)/revoke", grant.needsPin ? ["pin": .text(pin)] : [:])
    }
  }

  public func dismissFailure() {
    failure = nil
  }

  private func attempt(_ action: () async throws -> Void) async -> Bool {
    failure = nil
    do {
      try await action()
    } catch let error as SwitchError {
      failure = error.failure
    } catch {
      failure = Failure(
        code: "offline", message: "The switch cannot be reached. Try again.", ruleViolation: nil)
    }
    let worked = failure == nil
    await refresh()
    return worked
  }
}

private struct Account: Sendable {
  let user: User
  let asks: [Ask]
  let grants: [Grant]
  let activity: [ActivityRow]

  static func read(_ client: SwitchClient) async throws -> Account {
    async let me: User = client.get("/me")
    async let blocks: [Block] = client.get("/me/blocks")
    async let delegations: [Delegation] = client.get("/me/delegations")
    async let approvals: [Approval] = client.get("/me/approvals")
    async let mandates: [Mandate] = client.get("/me/mandates")
    async let transactions: [Transaction] = client.get("/me/transactions?limit=20")
    let user = try await me
    let (allBlocks, allMandates) = try await (blocks, mandates)

    // Built in typed steps. As one expression, it takes the compiler too long on a Mac.
    var asks: [Ask] = try await approvals.filter { $0.status == "pending" }.map(Ask.init)
    asks += allBlocks.filter { $0.status == "requested" }.map(Ask.init)

    var grants: [Grant] = allBlocks.filter { $0.status == "active" }.map(Grant.init)
    grants += try await delegations.filter { $0.status == "active" }.map(Grant.init)
    grants += allMandates.filter { $0.status == "active" || $0.status == "paused" }.map(Grant.init)

    let activity = try await transactions.map { ActivityRow($0, for: user.vpa) }
    return Account(user: user, asks: asks, grants: grants, activity: activity)
  }
}
