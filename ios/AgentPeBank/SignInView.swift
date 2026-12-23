import BankKit
import SwiftUI

struct SignInView: View {
  static let localSwitch = URL(string: "http://localhost:8080")!

  @Environment(Bank.self) private var bank
  @AppStorage("server") private var server = SignInView.localSwitch.absoluteString
  @State private var vpa = "asha@agentpe"
  @State private var pin = ""
  @State private var isBusy = false

  private let people = [
    ("asha@agentpe", "Asha (PIN 1111)"), ("ravi@agentpe", "Ravi (PIN 2222)"),
    ("meera@agentpe", "Meera (PIN 3333)"),
  ]

  var body: some View {
    Form {
      Section {
        VStack(alignment: .leading, spacing: 8) {
          Text("Test bank app").font(.title.bold())
          Text("Sign in as one of the made-up people to see and control what agents can spend.")
        }
        .listRowBackground(Color.clear)
        .listRowInsets(EdgeInsets())
      }
      Section {
        Picker("Test user", selection: $vpa) {
          ForEach(people, id: \.0) { person in Text(person.1).tag(person.0) }
        }
        PINField(pin: $pin)
      } footer: {
        Text("A made-up PIN for this simulator. Never type a real one.")
      }
      Section {
        if let failure = bank.failure { Refusal(failure: failure) }
        Button("Sign in", action: signIn)
          .disabled(isBusy || pin.isEmpty || switchAddress(server) == nil)
      }
      Section {
        TextField("Address", text: $server)
          .keyboardType(.URL)
          .textInputAutocapitalization(.never)
          .autocorrectionDisabled()
      } header: {
        Text("Switch")
      } footer: {
        Text("On an iPhone, use the address of the computer that runs the sandbox.")
      }
    }
  }

  private func signIn() {
    guard let address = switchAddress(server) else { return }
    isBusy = true
    Task {
      await bank.signIn(server: address, vpa: vpa, pin: pin)
      pin = ""
      isBusy = false
    }
  }
}

struct PINField: View {
  @Binding var pin: String

  var body: some View {
    SecureField("Test PIN", text: $pin)
      .keyboardType(.numberPad)
      // Keeps the password manager from offering to save a made-up PIN.
      .textContentType(.oneTimeCode)
  }
}
