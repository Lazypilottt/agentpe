import Foundation

// The switch's JSON, as documented in docs/api.md. Amounts are integer paise.
// Statuses and kinds are plain text, so a new one does not stop the app from working.

public struct User: Codable, Sendable, Equatable {
  public let id: String
  public let name: String
  public let vpa: String
  public let bank: String
  public let availablePaise: Int
  public let blockedPaise: Int
}

public struct Failure: Codable, Sendable, Equatable {
  public let code: String
  public let message: String
  /// The rulebook rule that blocked the request, when there is one.
  public let ruleViolation: String?
}

public struct Transaction: Codable, Sendable, Equatable, Identifiable {
  public let id: String
  public let kind: String
  public let status: String
  public let amountPaise: Int
  public let payerVpa: String
  public let payeeVpa: String
  public let note: String?
  public let failure: Failure?
  public let createdAt: Date
}

public struct Block: Codable, Sendable, Equatable, Identifiable {
  public let id: String
  public let status: String
  public let merchantName: String
  public let amountPaise: Int
  public let usedPaise: Int
  public let remainingPaise: Int
  public let validDays: Int
  public let requesterName: String?
  public let note: String?
  public let expiresAt: Date
}

public struct Delegation: Codable, Sendable, Equatable, Identifiable {
  public let id: String
  public let status: String
  public let secondaryType: String
  public let secondaryName: String
  public let mode: String
  public let needsUserAction: Bool
  public let perTxnLimitPaise: Int
  public let monthlyLimitPaise: Int?
  public let usedThisMonthPaise: Int
}

public struct Approval: Codable, Sendable, Equatable, Identifiable {
  public let id: String
  /// `pin` for a partial delegation, `user_action` for software that needs a tap.
  public let kind: String
  public let status: String
  public let delegationId: String
  public let secondaryName: String
  public let payeeVpa: String
  public let payeeName: String
  public let amountPaise: Int
  public let note: String?
  public let expiresAt: Date
}

public struct Mandate: Codable, Sendable, Equatable, Identifiable {
  public let id: String
  public let status: String
  public let merchantName: String
  public let maxAmountPaise: Int
  public let nextAmountPaise: Int
  public let frequency: String
  public let nextDueAt: Date?
}

struct SignedIn: Codable, Sendable {
  let token: String
  let user: User
}

struct SimulatedClock: Codable, Sendable {
  let now: Date
}

struct DeviceKey: Codable, Sendable {
  let id: String
}
