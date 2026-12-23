import BankKit
import SwiftUI

struct AccountView: View {
  @Environment(Bank.self) private var bank
  @State private var pinRequest: PINRequest?

  var body: some View {
    NavigationStack {
      List {
        Section { Balance() }
        Section("Waiting for you") {
          if bank.asks.isEmpty {
            Text("Nothing needs your approval.").foregroundStyle(.secondary)
          }
          ForEach(bank.asks) { ask in AskRow(ask: ask, pinRequest: $pinRequest) }
        }
        Section("What you have allowed") {
          if bank.grants.isEmpty {
            Text("No money is set aside, and nobody is linked to this account.")
              .foregroundStyle(.secondary)
          }
          ForEach(bank.grants) { grant in GrantRow(grant: grant, pinRequest: $pinRequest) }
        }
        Section("Activity") {
          if bank.activity.isEmpty {
            Text("No payments yet.").foregroundStyle(.secondary)
          }
          ForEach(bank.activity) { row in ActivityLine(row: row) }
        }
      }
      .animation(.default, value: bank.activity)
      .animation(.default, value: bank.grants)
      .animation(.default, value: bank.asks)
      .refreshable { await bank.refresh() }
      .navigationTitle("Test bank app")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .topBarLeading) { Connection(isLive: bank.isLive) }
        ToolbarItem(placement: .topBarTrailing) {
          Button("Sign out") { bank.signOut() }
        }
      }
    }
    .safeAreaInset(edge: .bottom) {
      if let failure = bank.failure {
        HStack(alignment: .top) {
          Refusal(failure: failure)
          Spacer()
          Button("Dismiss") { bank.dismissFailure() }.font(.footnote)
        }
        .padding()
        .background(.regularMaterial, in: .rect(cornerRadius: 12))
        .padding(.horizontal)
      }
    }
    .sheet(
      item: $pinRequest,
      onDismiss: { bank.dismissFailure() },
      content: { request in PINSheet(request: request) }
    )
  }
}

private struct Balance: View {
  @Environment(Bank.self) private var bank

  var body: some View {
    if let user = bank.user {
      VStack(alignment: .leading, spacing: 4) {
        Text(user.name).font(.headline)
        Text("\(user.vpa) · \(user.bank)").font(.footnote).foregroundStyle(.secondary)
        Text(rupees(user.availablePaise))
          .font(.system(.largeTitle, weight: .semibold))
          .monospacedDigit()
          .contentTransition(.numericText())
          .animation(.default, value: user.availablePaise)
        Text("test money available, \(rupees(user.blockedPaise)) set aside in blocks")
          .font(.subheadline)
          .monospacedDigit()
      }
      .accessibilityElement(children: .combine)
    }
  }
}

private struct Connection: View {
  let isLive: Bool

  var body: some View {
    Label(
      isLive ? "Live" : "Connecting",
      systemImage: isLive ? "dot.radiowaves.left.and.right" : "wifi.slash"
    )
    .labelStyle(.titleAndIcon)
    .font(.footnote)
    .foregroundStyle(.secondary)
  }
}

private struct AskRow: View {
  @Environment(Bank.self) private var bank
  let ask: Ask
  @Binding var pinRequest: PINRequest?
  @State private var isBusy = false

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(ask.title).font(.headline)
      Text(ask.detail).font(.subheadline)
      if let note = ask.note {
        Text("Their note: “\(note)”").font(.subheadline).foregroundStyle(.secondary)
      }
      Text(ask.until).font(.footnote).foregroundStyle(.secondary)
      HStack {
        Button("Decline") { act { await bank.decline(ask) } }
          .buttonStyle(.bordered)
        Button("Approve") {
          if ask.needsPin {
            pinRequest = .approve(ask)
          } else {
            act { await bank.approve(ask) }
          }
        }
        .buttonStyle(.borderedProminent)
      }
      .disabled(isBusy)
    }
    .padding(.vertical, 4)
  }

  private func act(_ action: @escaping () async -> Bool) {
    isBusy = true
    Task {
      _ = await action()
      isBusy = false
    }
  }
}

private struct GrantRow: View {
  @Environment(Bank.self) private var bank
  let grant: Grant
  @Binding var pinRequest: PINRequest?
  @State private var isBusy = false

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(grant.title).font(.headline)
      if let used = grant.used { ProgressView(value: used).tint(.meter) }
      if let usage = grant.usage { Text(usage).font(.subheadline).monospacedDigit() }
      Text(grant.detail).font(.footnote).foregroundStyle(.secondary)
      Button("Stop", role: .destructive) {
        if grant.needsPin {
          pinRequest = .stop(grant)
        } else {
          // One tap, without a question: stopping an agent should be easy.
          isBusy = true
          Task {
            await bank.stop(grant)
            isBusy = false
          }
        }
      }
      .buttonStyle(.bordered)
      .disabled(isBusy)
      .accessibilityLabel("Stop: \(grant.title)")
    }
    .padding(.vertical, 4)
  }
}

private struct ActivityLine: View {
  let row: ActivityRow

  /// A status always has an icon and a word, so colour is never the only signal.
  private var look: (icon: String, color: Color) {
    switch row.tone {
    case .good: ("checkmark.circle.fill", .good)
    case .waiting: ("ellipsis.circle.fill", .waiting)
    case .returned: ("arrow.uturn.backward.circle.fill", .returned)
    case .bad: ("xmark.circle.fill", .bad)
    }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      HStack(alignment: .firstTextBaseline) {
        Text(row.title).fontWeight(.medium)
        Spacer()
        Text(row.amount).monospacedDigit()
      }
      HStack(alignment: .firstTextBaseline) {
        Text(row.detail).foregroundStyle(.secondary)
        Spacer()
        Label {
          Text(row.status)
        } icon: {
          Image(systemName: look.icon).foregroundStyle(look.color)
        }
        .labelStyle(.titleAndIcon)
      }
      .font(.footnote)
      if let failure = row.failure { Refusal(failure: failure) }
    }
    .accessibilityElement(children: .combine)
  }
}
