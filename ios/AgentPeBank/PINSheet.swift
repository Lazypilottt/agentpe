import BankKit
import SwiftUI

/// What the user is about to confirm with their test PIN.
enum PINRequest: Identifiable {
  case approve(Ask)
  case stop(Grant)

  var id: String {
    switch self {
    case .approve(let ask): ask.id
    case .stop(let grant): grant.id
    }
  }
}

struct PINSheet: View {
  let request: PINRequest

  @Environment(Bank.self) private var bank
  @Environment(\.dismiss) private var dismiss
  @State private var pin = ""
  @State private var isBusy = false

  private var words: (title: String, button: String) {
    switch request {
    case .approve(let ask): (ask.title, "Approve \(ask.amount)")
    case .stop(let grant): ("Stop \(grant.title) for good?", "Stop")
    }
  }

  var body: some View {
    VStack(spacing: 0) {
      Notices()
        .padding(.top, 8)
        .background(Color.sand)
      NavigationStack { form }
    }
    .presentationDetents([.medium, .large])
    // The drag handle would cover the notice.
    .presentationDragIndicator(.hidden)
  }

  private var form: some View {
    Form {
      Section {
        Text(words.title).font(.headline)
      }
      Section {
        PINField(pin: $pin)
        if let failure = bank.failure { Refusal(failure: failure) }
      } footer: {
        Text("A made-up PIN for this simulator. Never type a real one.")
      }
    }
    .toolbar {
      ToolbarItem(placement: .cancellationAction) {
        Button("Cancel") { dismiss() }
      }
      ToolbarItem(placement: .confirmationAction) {
        Button(words.button, action: confirm).disabled(isBusy || pin.isEmpty)
      }
    }
  }

  private func confirm() {
    isBusy = true
    Task {
      let worked =
        switch request {
        case .approve(let ask): await bank.approve(ask, pin: pin)
        case .stop(let grant): await bank.stop(grant, pin: pin)
        }
      pin = ""
      isBusy = false
      if worked { dismiss() }
    }
  }
}
