import BankKit
import SwiftUI

@main
struct AgentPeBankApp: App {
  @State private var bank: Bank

  init() {
    let saved = UserDefaults.standard.string(forKey: "server").flatMap(switchAddress)
    _bank = State(initialValue: Bank(server: saved ?? SignInView.localSwitch))
  }

  var body: some Scene {
    WindowGroup {
      RootView().environment(bank)
    }
  }
}

struct RootView: View {
  @Environment(Bank.self) private var bank
  @Environment(\.scenePhase) private var phase

  private struct Following: Equatable {
    let session: UUID
    let isActive: Bool
  }

  var body: some View {
    VStack(spacing: 0) {
      Notices()
      if bank.isSignedIn {
        AccountView()
      } else {
        SignInView()
      }
    }
    .tint(.accentInk)
    // One connection while the app is in front. It opens again after signing in or coming back.
    .task(id: Following(session: bank.session, isActive: phase == .active)) {
      if phase == .active { await bank.follow() }
    }
  }
}
