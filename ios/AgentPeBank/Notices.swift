import BankKit
import SwiftUI

/// At the top of every screen and sheet.
struct Notices: View {
  @Environment(Bank.self) private var bank

  var body: some View {
    VStack(spacing: 0) {
      Text("**Test money only.** Independent simulator, not affiliated with NPCI or any bank.")
        .padding(8)
        .frame(maxWidth: .infinity)
        .background(Color.sand)
      if let notice = bank.experimentalNotice {
        Text("**Agent registry is on:** \(notice).")
          .padding(8)
          .frame(maxWidth: .infinity)
          .background(Color.page)
      }
      Divider()
    }
    .font(.footnote)
    .multilineTextAlignment(.center)
    .background(Color.sand)
  }
}

/// An icon close to its words. In a list, a `Label` would put the icon in a wide column of its own.
struct IconAndText: View {
  let icon: String
  let color: Color
  let text: String

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 4) {
      Image(systemName: icon).foregroundStyle(color).accessibilityHidden(true)
      Text(text)
    }
  }
}

/// Why the switch said no, with the rule in the rulebook.
struct Refusal: View {
  let failure: Failure

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      IconAndText(icon: "xmark.octagon.fill", color: .badInk, text: failure.message)
        .foregroundStyle(Color.badInk)
      if let rule = failure.ruleViolation {
        Text("Rule: \(Text(rule).monospaced())").foregroundStyle(.secondary)
      }
    }
    .font(.footnote)
    .accessibilityElement(children: .combine)
  }
}
