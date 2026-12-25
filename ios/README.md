# iPhone bank app

A SwiftUI version of the test bank app. Sign in as a made-up user, see what you have allowed, approve what agents ask for, watch their payments arrive, and stop an agent. Money set aside for a shop is stopped with one tap, and a full delegation with your PIN.

Independent simulator, not affiliated with NPCI or any bank. No real money.

## Run it

You need a Mac with Xcode 26 or later, and the sandbox running (`docker compose up`).

1. Open `ios/AgentPeBank.xcodeproj`.
2. Choose an iPhone simulator and press Run.
3. Sign in as Aditya with the PIN 1111.

On a real iPhone, choose your team under Signing & Capabilities, and on the sign-in screen type the address of your computer, such as `http://my-mac.local:8080`. The computer and the iPhone must be on the same network.

To watch an agent shop, give one the [payment tools](../docs/bridges.md#payment-tools-over-mcp) and ask it to buy something. Its request appears under **Waiting for you**. Approve it, let it shop, then press **Stop**: its next payment is refused.

## What is where

- **`BankKit/`** is a Swift package with everything except the screens: the connection to the switch, live events, signing and the view model `Bank`. It uses only Apple's libraries.
- **`AgentPeBank/`** has the screens.
- **`AgentPeBankUITests/`** has a UI test that stops an agent while it shops.

When a software or AI agent needs a tap, the app signs the proof described under [Proof of a user action](../docs/api.md#proof-of-a-user-action). The key is made on the phone, stays in memory and is gone after signing out.

Setting money aside, linking agents and AutoPay are set up in the web bank app at `http://localhost:5173/bank`. AutoPay debits that need your approval are approved there too.

## Tests

The tests of `BankKit`, on a Mac or on Linux:

```bash
cd ios/BankKit && swift test
```

With `BANK_SWITCH_URL=http://localhost:8080` they also run against a real switch. The UI test needs one too, and both **reset that sandbox**:

```bash
xcodebuild test -project ios/AgentPeBank.xcodeproj -scheme AgentPeBank -destination 'platform=iOS Simulator,name=iPhone 17'
```

Set `TEST_RUNNER_SWITCH_URL` to test against another address than `http://localhost:8080`.
