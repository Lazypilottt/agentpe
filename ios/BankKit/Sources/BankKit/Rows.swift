import Foundation

// What the screens show, worked out here so that the tests can read it.

/// A request that waits for the user's answer.
public struct Ask: Identifiable, Sendable, Equatable {
  enum Source: Sendable, Equatable {
    case block(Block)
    case approval(Approval)
  }

  let source: Source
  public let id: String
  public let title: String
  public let detail: String
  /// Written by whoever asks, so the screen shows it as their words.
  public let note: String?
  public let until: String
  /// Without a PIN, one tap is enough.
  public let needsPin: Bool
  public let amount: String

  init(_ block: Block) {
    source = .block(block)
    id = block.id
    amount = rupees(block.amountPaise)
    title =
      "\(block.requesterName ?? "An agent") wants to set aside \(amount) for \(block.merchantName)"
    detail =
      "The shop can take money from it for \(block.validDays) days without asking again. You can stop it at any time."
    note = block.note
    until = "Answer by \(shortTime(block.expiresAt)) IST"
    needsPin = true
  }

  init(_ approval: Approval) {
    source = .approval(approval)
    id = approval.id
    amount = rupees(approval.amountPaise)
    title = "\(approval.secondaryName) wants to pay \(amount) to \(approval.payeeName)"
    detail = approval.payeeVpa
    note = approval.note
    until = "Answer by \(shortTime(approval.expiresAt)) IST"
    needsPin = approval.kind == "pin"
  }

  var path: String {
    switch source {
    case .block(let block): "/reserve/blocks/\(block.id)"
    case .approval(let approval): "/circle/approvals/\(approval.id)"
    }
  }
}

/// Something the user has allowed, with a way to stop it.
public struct Grant: Identifiable, Sendable, Equatable {
  public let id: String
  public let title: String
  public let detail: String
  /// How much of the limit is used, from 0 to 1.
  public let used: Double?
  public let usage: String?
  /// Money set aside, and people who can only ask, are stopped with one tap.
  public let needsPin: Bool
  let path: String

  init(_ block: Block) {
    id = block.id
    title = "Set aside for \(block.merchantName)"
    detail = "Ends \(shortTime(block.expiresAt)) IST"
    used = share(block.usedPaise, of: block.amountPaise)
    usage =
      "\(rupees(block.usedPaise)) spent, \(rupees(block.remainingPaise)) left of \(rupees(block.amountPaise))"
    needsPin = false
    path = "/reserve/blocks/\(block.id)"
  }

  init(_ delegation: Delegation) {
    let limit = rupees(delegation.perTxnLimitPaise)
    id = delegation.id
    title = "\(delegation.secondaryName) (\(profileName(delegation.secondaryType)))"
    detail =
      if delegation.mode == "partial" {
        "Can ask. You approve every payment with your PIN."
      } else if delegation.needsUserAction {
        "Can pay shops up to \(limit) at a time, after you tap approve."
      } else {
        "Can pay up to \(limit) at a time."
      }
    if let monthly = delegation.monthlyLimitPaise {
      used = share(delegation.usedThisMonthPaise, of: monthly)
      usage = "\(rupees(delegation.usedThisMonthPaise)) of \(rupees(monthly)) this month"
    } else {
      used = nil
      usage = "\(rupees(delegation.usedThisMonthPaise)) this month"
    }
    needsPin = delegation.mode == "full"
    path = "/circle/delegations/\(delegation.id)"
  }

  init(_ mandate: Mandate) {
    id = mandate.id
    title = "AutoPay to \(mandate.merchantName)"
    let next =
      if mandate.status == "paused" {
        " Paused."
      } else if let due = mandate.nextDueAt {
        " Next on \(shortTime(due)) IST."
      } else {
        ""
      }
    detail =
      "\(rupees(mandate.nextAmountPaise)) \(mandate.frequency), never more than \(rupees(mandate.maxAmountPaise)).\(next)"
    used = nil
    usage = nil
    needsPin = true
    path = "/autopay/mandates/\(mandate.id)"
  }
}

private func share(_ part: Int, of whole: Int) -> Double {
  whole > 0 ? min(1, Double(part) / Double(whole)) : 0
}

/// One line of the account's activity.
public struct ActivityRow: Identifiable, Sendable, Equatable {
  public enum Tone: Sendable { case good, waiting, returned, bad }

  public let id: String
  public let title: String
  public let detail: String
  public let amount: String
  public let status: String
  public let tone: Tone
  public let failure: Failure?

  init(_ txn: Transaction, for vpa: String) {
    let paid = txn.payerVpa == vpa
    // A refused or returned payment changed nothing, so it gets no plus or minus.
    let moved = txn.status != "failed" && txn.status != "reversed"
    id = txn.id
    title = paid ? txn.payeeVpa : txn.payerVpa
    detail = "\(kindName(txn.kind)), \(shortTime(txn.createdAt))"
    amount = (moved ? (paid ? "−" : "+") : "") + rupees(txn.amountPaise)
    status = words(txn.status)
    tone =
      switch txn.status {
      case "success", "late_success": .good
      case "reversed": .returned
      case "failed": .bad
      default: .waiting
      }
    failure = txn.failure
  }
}
