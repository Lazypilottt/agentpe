import Foundation

/// ₹1,23,456.50, with paise only when there are any.
public func rupees(_ paise: Int) -> String {
  // Not `.currency`: whether it puts a space after ₹ depends on the system.
  "₹"
    + (Decimal(paise) / 100).formatted(
      .number.locale(Locale(identifier: "en_IN"))
        .precision(.fractionLength(paise % 100 == 0 ? 0 : 2)))
}

/// 10 Jan, 12:00 in Indian time, whatever the phone is set to.
public func shortTime(_ date: Date) -> String {
  var style = Date.VerbatimFormatStyle(
    format:
      "\(day: .defaultDigits) \(month: .abbreviated), \(hour: .twoDigits(clock: .twentyFourHour, hourCycle: .zeroBased)):\(minute: .twoDigits)",
    timeZone: TimeZone(identifier: "Asia/Kolkata")!, calendar: Calendar(identifier: .gregorian))
  style.locale = Locale(identifier: "en_GB")
  return date.formatted(style)
}

/// late_success becomes "Late success".
public func words(_ name: String) -> String {
  let text = name.replacing("_", with: " ")
  return text.prefix(1).uppercased() + text.dropFirst()
}

func kindName(_ kind: String) -> String {
  switch kind {
  case "pay": "Payment"
  case "collect": "Collect request"
  case "reserve_debit": "Block debit"
  case "circle_full": "Delegated payment"
  case "circle_partial": "Delegated, approved with PIN"
  case "autopay_debit": "AutoPay debit"
  case "registry_debit": "Payment by a registered agent"
  default: words(kind)
  }
}

func profileName(_ type: String) -> String {
  type == "ai" ? "AI agent" : words(type)
}
