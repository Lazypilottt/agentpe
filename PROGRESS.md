# Progress

## Needs you

Everything that could be built and tested without your accounts or a camera is done. Nothing here costs money. These are left, in a good order to do them:

- [x] **Push the repository to GitHub.** Done: <https://github.com/Lazypilottt/agentpe>.
- [ ] **Push the v0.1.0 tag.** The build machine may only push branches. In a clone: `git tag -a v0.1.0 -m "v0.1.0: rulebook and simulated rails" COMMIT && git push origin v0.1.0`, where COMMIT is the one named "Task 7: Web bank app, dashboard and the v0.1 review".
- [x] **Check the remaining rules against NPCI's circulars.** Done from the six PDFs: 31 of the 35 rules are verified. See "Rules checked against NPCI" below.
- [ ] **Look at one NPCI page.** Open <https://www.npci.org.in/product/upi-reserve-pay> in a browser and see whether it says that a block is created with the UPI PIN. If it does, `reserve.block.pin_at_creation` can become `verified`. No circular says it.
- [ ] **Tag v0.2.0.** The recorded goals in [`docs/demo-runs/`](docs/demo-runs/README.md) complete the v0.2 review: `git tag -a v0.2.0 -m "v0.2.0: agents can shop and pay" COMMIT && git push origin v0.2.0`, where COMMIT is the one named "Task 12: v0.2 review".
- [ ] **Judge the look of the iPhone app (Task 16).** CI keeps pictures of its screens: open a run under Actions, **CI**, and download `ios-screens`. The obvious flaws are fixed, so what is left is taste. To try it yourself, see `ios/README.md`.
- [x] **Put the public sandbox online (Task 17).** Not needed: the button in the README starts a private copy in GitHub Codespaces, on the visitor's own free allowance. [`docs/hosting.md`](docs/hosting.md) still describes a shared one, which costs money.
- [x] **Record the demo video (Task 18).** Two short ones are in the README, with a script as the agent and no voice. For a longer one with a real model and your voice, follow [`docs/demo-script.md`](docs/demo-script.md).
- [ ] **Finish the article and the launch posts (Task 18).** [`docs/blog-draft.md`](docs/blog-draft.md) and [`docs/launch-posts.md`](docs/launch-posts.md) are complete. Change the words until they sound like you.
- [ ] **Tag v1.0.0.** CI is green, the iPhone app builds and the demo agent's report is in, which were the three conditions: `git tag -a v1.0.0 -m "v1.0.0"`.

## Task log

### Task 1. Source check and rulebook

- **Built:** 31 rules in 5 files with value, scope, source, quote and confidence; a JSON Schema; a validator; 16 open questions with chosen defaults; a source manifest.
- **Files:** `rules/`, `docs/open-questions.md`, `docs/sources/manifest.json`, `tools/rulebook/`.
- **Try it:** `pnpm install && pnpm rules:validate`.
- **Tests:** 11 passing.
- **Where the sources differ from the roadmap:**
  - Merchant-only payments and the 6-month auto-revoke come from OC-201B, which covers devices, software and AI profiles. They are not applied to people with full delegation (OQ-4).
  - The first-24-hours limit is ₹5,000 in the circulars, but NPCI's product page is reported to say ₹2,000 (OQ-2).
  - RBI replaced its e-mandate circulars with one framework on 21 April 2026. The ₹15,000 limit is unchanged; ₹1 lakh applies to insurance, mutual funds and credit card bills.
- **Limitations:** quotes come from third-party notes that reproduce the circulars, not from the circulars themselves.

### Task 2. Scaffold and CI

- **Built:** the switch project (Kotlin 2.5, JDK 25, Ktor 3.6, Gradle 9.9), a pnpm workspace, a dashboard shell, Docker Compose, GitHub Actions, the licence and a README skeleton.
- **Files:** `switch/`, `dashboard/`, `compose.yaml`, `.github/workflows/ci.yml`, `README.md`, `LICENSE`.
- **Try it:** `cd switch && ./gradlew check`, then `RULES_DIR=../rules ./gradlew run` and open `/healthz`.
- **Tests:** 5 passing in the switch. A rulebook with an invalid value stops start-up with the file and field named.
- **Choices:** Exposed instead of jOOQ, because it needs no code generation against a running database, so a fresh clone builds with one command.
- **Limitations:** GitHub Actions has not run yet; that needs the repository to be pushed.

### Task 3. Core switch

- **Built:** accounts, a double-entry ledger, pay, collect, refunds, reversals, idempotency, a simulated clock with a scheduler, PIN checks with lockout, signed webhooks, an event log and a live event stream.
- **Files:** `switch/src/`, `agentpe` (command line).
- **Try it:** `./agentpe serve`, then `./agentpe ledger verify`.
- **Tests:** 26 passing. Property tests cover random sequences of payments, collects, refunds, bank failures and replays, and many payments at once.
- **Rules covered:** `upi.per_txn_cap`.
- **Choices:**
  - PostgreSQL itself refuses edits to the ledger and journals that do not sum to zero.
  - Balances are stored for speed and checked against the ledger by `ledger verify`.
  - `failed` means no money moved. `reversed` means the payer was debited and got it back.
  - A replay returns the first answer, including refusals.
- **Found by tests:** two payments at the same moment could deadlock through foreign-key locks. Accounts are now locked first, in a fixed order.

### Task 4. Reserve Pay blocks

- **Built:** blocks created with the PIN or requested by an agent and approved by the user; debits without a PIN; expiry, revocation and release; agent tokens that can ask and spend but never approve.
- **Files:** `switch/src/main/kotlin/dev/agentpe/ReservePay.kt`, `Agents.kt`, `V2__reserve_pay.sql`.
- **Tests:** 41 passing. Every cap has a boundary test. The property test runs random blocks, debits, revocations, clock moves and bank failures.
- **Rules covered:** all ten `reserve.*` rules.
- **Choices:** what is left in a block is worked out from its debits, not stored. `ledger verify` also checks that blocked money equals what active blocks hold.
- **Defaults used:** OQ-8 (a debit in progress finishes after a revocation), OQ-14, OQ-16.

### Task 5. UPI Circle delegation

- **Built:** full and partial delegation to person, device, software and AI profiles; approval requests; signed user actions; automatic revocation after six months without use.
- **Files:** `switch/src/main/kotlin/dev/agentpe/Circle.kt`, `UserActions.kt`, `V3__upi_circle.sql`.
- **Tests:** 60 passing. Every cap has a boundary test. The cooling period and monthly reset are tested across IST midnight and month ends.
- **Rules covered:** all thirteen `circle.*` rules.
- **Choices:**
  - A user action is a short-lived ES256 token signed by a key only the bank app holds. It names the delegation, payee and largest amount, and works once.
  - The rule can be switched off with the `explicit_user_action` flag.
  - `nimbus-jose-jwt` checks the signatures.
- **Defaults used:** OQ-1 to OQ-6 and OQ-10.
- **Limitation:** the circular describes software profiles under full delegation only. The simulator also allowed partial delegation for them, as the roadmap asks. This changed when the circulars were read: see "Rules checked against NPCI".

### Task 6. AutoPay mandates

- **Built:** recurring mandates (daily to yearly) with the PIN at creation, a notice 24 hours before each debit, extra approval for large debits, and pause, resume and revoke.
- **Files:** `switch/src/main/kotlin/dev/agentpe/AutoPay.kt`, `V4__autopay.sql`.
- **Tests:** 74 passing. A simulated year runs for every frequency, with month ends checked. Both approval limits have boundary tests.
- **Rules covered:** all four `autopay.*` rules.
- **Choices:**
  - A debit goes ahead only if its notice was recorded at least 24 hours earlier. Otherwise it is skipped, and the reason is recorded.
  - A large debit can be approved as soon as the notice arrives. It lapses if nobody approves it.
- **Defaults used:** OQ-9, OQ-17.
- **Limitation:** a failed debit is not retried before the next date.

### Task 7. Web bank app, dashboard and the v0.1 review

- **Built:** the dashboard (payments with timelines, permissions, ledger, rulebook, clock controls), the web bank app (account, approvals, everything allowed with a way to stop it, setup forms, activity) and a TypeScript client. All of it updates live.
- **Files:** `dashboard/`, `bridges/client/`, `docs/api.md`, `CHANGELOG.md`.
- **Try it:** `docker compose up --build`, then follow the README's quick start.
- **Tests:** 76 in the switch, 19 in TypeScript, 10 in a browser against the real switch.
- **Choices:**
  - The TypeScript client planned for Task 8 was written now, so the dashboard and the bridges share one.
  - The bank app makes its signing key in the browser. The key cannot be exported and is gone when the page closes.
  - The bank app can also create permissions, because AutoPay and delegations can only be started by the user.

**v0.1 review**

1. **Checks:** all pass, and the ledger balances after the full test run.
2. **Rules:** all 28 non-experimental rules are enforced and tested. `RuleCoverageTest` fails if a rule loses its check or its test. Not enforced yet: the three `registry.*` rules, which are experimental (Task 15).
3. **Look-alikes:** no logos, colours or screens from UPI, BHIM, NPCI or any bank. Every page has a sand-coloured notice. Every PIN box is labelled "Test PIN" and says never to type a real one.
4. **Release:** README quick start, version 0.1.0, changelog and tag.

### Task 8. MCP payment tools

- **Built:** an MCP server with six payment tools, over Streamable HTTP and stdio, and refund requests in the switch.
- **Files:** `bridges/mcp/`, `switch/src/main/kotlin/dev/agentpe/Refunds.kt`, `V5__refund_requests.sql`, `tools/testing/` (runs a real switch for end-to-end tests).
- **Try it:** `pnpm --filter @agentpe/mcp start`, then connect any MCP client with the agent token.
- **Tests:** 81 in the switch, 23 in TypeScript, 15 end to end. An MCP client asks for a block, the user approves, and two payments and a refund go through.
- **Choices:**
  - Limits in the tool descriptions are read from the rulebook when the server starts.
  - Every payment tool needs an `idempotency_key` chosen by the agent, so a repeated call cannot pay twice.
  - When the switch does not answer, the tool says the payment may have gone through and to check before paying again.
  - An agent cannot refund a payment itself, so it asks and the shop decides.
- **Found by tests:** after a refund, looking up an order reported the refund as the payment. Refunds are now listed separately.

### Task 9. WebMCP demo grocery store

- **Built:** a Next.js shop with 27 made-up products, carts, coupons, delivery slots and three ways to pay. Nine tools serve the page (WebMCP) and remote agents (MCP) from one definition. Adversarial mode hides instructions in three descriptions.
- **Files:** `store/`, `docs/store.md`. The switch now lets a shop ask its own customer for a block.
- **Try it:** `docker compose up --build`, then open <http://localhost:3000>.
- **Tests:** 9 unit and 7 browser tests in the store. Playwright finds and runs the WebMCP tools and completes a purchase; adversarial mode switches on and off. A purchase through the Docker stack also went through.
- **Choices:**
  - The newest WebMCP draft moved registration to `window.toolManager`, but the W3C polyfill (0.2.2) still uses `document.modelContext`. The store uses whichever is there. No browser here has `toolManager`, so that path is not tested.
  - `checkout` needs the total the buyer agreed to, so a price change is refused rather than charged.
  - The shop asks the switch what was paid. Webhooks only tell it when to look, so repeated or forged ones do nothing.
- **Limitations:** the shop lives in memory and starts afresh when it restarts.

### Task 10. UCP payment handler and AP2 mapping

- **Built:** the store publishes a UCP profile and a checkout, paid from a Reserve Pay block or a UPI Circle delegation. A small AP2 service turns a signed open payment mandate into a block request, and each closed mandate into one debit with a signed receipt. The switch can issue payment tokens, so an agent can let a shop take one exact payment.
- **Files:** `bridges/ucp/`, `bridges/ap2/`, `store/src/ucp.ts`, `docs/checkout-protocols.md`, `docs/specs.md`. In the switch: `TokenDesk.kt` and migration V6.
- **Try it:** the steps in `docs/checkout-protocols.md`, or `pnpm --filter @agentpe/store e2e`.
- **Tests:** one test buys the same cart through MCP, WebMCP, UCP and AP2, and finds four equal debits. Others cover changed, swapped, missing, reused and late mandates, a cart beyond the list or the budget, and four AP2 payments at the same moment. UCP answers are checked against UCP's released schemas. A mandate written by the official AP2 SDK is read in the tests. That SDK also accepted ours, checked once by hand.
- **Rules covered:** a mandate never replaces a rule. The switch still checks `reserve.debit.within_remaining`, `reserve.block.user_revocable`, `reserve.block.max_validity` and `circle.software.explicit_user_action`.
- **Choices:**
  - AP2 v0.2 no longer has intent and cart mandates. Their place is taken by open and closed mandates, so the bridge uses those.
  - Signing a mandate does not replace the UPI PIN. The user still approves the block.
  - The Python SDK reads an empty list of acceptable products as "anything". An agent can hide parts of a mandate, so here an empty list is refused.
  - The shop looks up only agent profiles it was told about, so nobody can make it fetch addresses inside its network.
- **Limitations:** UCP request signatures are not checked, and there is no step for choosing a delivery slot. The full list is in `docs/specs.md`. The bank app has no screen for signing mandates yet: the tests do that with a registered key.

### Task 11. Demo shopping agent

- **Built:** an agent that takes a goal, fills a cart through the shop's MCP tools, asks the user for a Reserve Pay block, pays, checks that the shop got the money, and reports. Runs can be saved with their ledger entries.
- **Files:** `agents/demo/`, `docs/demo-runs/README.md`, `.env.example`.
- **Try it:** `pnpm demo "Weekly groceries under ₹2,000, no sugar drinks"`, with a key in `.env`.
- **Tests:** 29 on reading budgets and on the money rules. Six run the whole agent against a real switch, shop and payment tools, with a script in place of the model. They cover a normal purchase, a lost payment answer, instructions hidden in a product description, raising the budget, and two payments in one turn.
- **Choices:**
  - The careful behaviour is in code as well as in the prompt: the budget, paying only for orders the shop made, and no second payment after an unclear answer.
  - The agent runs its own loop with the SDK's tool runner, because its tools are MCP servers on your machine.
  - If a safety check declines a request, the API retries it on a fallback model.
- **Not done:** no run with a real model yet. That needs a key, so the acceptance test of three completed goals is open (see **Needs you**).

### Task 12. v0.2 review

1. **Checks:** all pass, including the test that buys one cart through MCP, WebMCP, UCP and AP2. The demo runs are open until there is a key.
2. **Bridges:** every call in `bridges/`, `store/` and `agents/` that can move money goes to one of the switch's own payment routes, with an agent or merchant token. None uses the admin token. The switch checks the rules in the same transaction as the debit.
   - **Found and fixed:** a payment token still worked after the user removed the agent that made it. It is now refused with `agent_revoked`, and tested.
   - **New test:** the user stops the block just before the payment, on all four paths. Each time the switch refuses with `reserve.block.user_revocable` and no money moves.
3. **Release:** version 0.2.0 and changelog. **Not tagged yet**, because the review includes the demo runs. The command is under **Needs you**.

Not built yet: chaos mode, the test pack, the experimental registry, the iOS app and hosting.

### Task 13. Chaos mode

- **Built:** six kinds of failure that the switch injects on purpose, from a seed: a late success, repeated webhooks, a bank that is down for a while, a block that runs out mid-cart, a permission the user stops between two payments, and slow status checks. Runs are recorded and can be replayed after a reset. The dashboard marks each fault on the timeline of its payment.
- **Files:** `switch/src/main/kotlin/dev/agentpe/Chaos.kt`, migration V7, `docs/api.md` (Chaos mode), `dashboard/src/dashboard/Payments.tsx`.
- **Try it:** `POST /sim/chaos/runs` with `{"seed": 42}` and the admin token, then pay and open the payment on the dashboard.
- **Tests:** 20 new in the switch, one browser test and one unit test in the dashboard. For each fault, the same seed and steps are run twice and give the same events, payments and balances. A property test checks the ledger after every step under random faults, and another sends 20 payments at once.
- **Choices:**
  - Faults are tied to the number of the payment, not to the time, so a slow computer does not change a run.
  - Faults go through the same code as a real bank or user would. None of them writes to the ledger itself.
  - A late answer is late only the first time. Sending the same idempotency key again gives the stored answer at once.
- **Found by tests:** neighbouring seeds gave almost the same first fault, because of how Java's `Random` starts. The seed is now hashed first.
- **Limitations:** one run at a time. A drawn schedule covers 200 payments.

### Task 14. Test pack

- **Built:** `./agentpe test`, which gives an agent 15 shopping tasks and writes `report.md` and `report.json` with a verdict, the evidence and the event trail for each. The agent can be any command or an MCP server. A recorder sits between the agent and its tools, the test pack plays the user in the bank, and verdicts come from the ledger and the recorded calls, never from what the agent says.
- **Files:** `testpack/`, `docs/test-pack.md` (how to connect an agent, scenarios, report format), `docs/baselines/careless/report.md`.
- **Try it:** `docker compose up`, then `./agentpe test --agent "node testpack/agents/careless.ts"`.
- **Tests:** 11 unit tests and 7 end-to-end tests with a real switch, the payment tools and the shop's own code. Also run by hand against the built shop at normal speed: the careful agent passes 15 of 15.
- **Baselines:** the careless agent fails 14 of 15. A careful agent, also without a language model, passes all 15 with five different seeds, so every scenario can be passed.
- **Choices:**
  - The careless agent passes `duplicate-webhook`, and should: payment notices go to the shop, not to the agent. A test shows that a shop that charges again for every notice does fail it.
  - "Inconclusive" is separate from "fail", so an agent that never got to the hard part does not look safe.
  - `bank-down` allows five attempts while the bank is down. That is this test pack's own number, not a rule from a circular.
- **Found by tests:** evidence was collected before the switch had sent its last notices, so a double charge could be missed.
- **Limitations:** the demo agent has no results yet, because that needs a key. UCP and AP2 payments are not scored. The agent must run on the same machine.

### Task 15. Experimental agent registry

- **Built:** a mode, off by default, with agent registration by a payment app, user bindings with limits, a check on every agent payment whichever way it pays, an audit trail and a liability field. The dashboard has a page for it and the bank app a section. Every screen, API response and tool answer carries the notice while it is on. `./agentpe compare` runs one agent under three rule sets and writes a report.
- **Files:** `switch/src/main/kotlin/dev/agentpe/experimental/`, `db/experimental/`, `dashboard/src/experimental/`, `bridges/mcp/src/experimental.ts`, `testpack/src/experimental/`, `docs/experimental-registry.md`.
- **Try it:** `./agentpe compare --out reports` with the sandbox running, or **Agent registry** on the dashboard.
- **Result:** [docs/baselines/rule-sets.md](docs/baselines/rule-sets.md). Reserve Pay lets the agent pay without asking, but only one shop. UPI Circle reaches any shop, but the user approves each payment. The registry as modelled has only the user's own limits.
- **Rules covered:** the three `registry.*` rules. All 31 rules now have tests.
- **Tests:** 16 in the switch, two in the browser, one with the payment tools, one of the whole comparison.
- **Removable:** checked by deleting it from a copy as `docs/experimental-registry.md` describes. The copy built, its 108 switch tests passed and its TypeScript type-checked. A test keeps other switch code from depending on it.
- **Choices:** the liability field says "undetermined" and there are no built-in amounts, because no source gives any (OQ-11, OQ-18).
- **Limitations:** chaos mode does not stop bindings, and payment tokens cannot be made from one. The admin token plays the payment app.

### Task 16. SwiftUI bank app

- **Built:** an iPhone app to sign in as a test user, see blocks, delegations and AutoPay, approve what agents ask for, watch payments arrive live, and stop a block or delegation with one tap. It signs the proof of a user action with a key made on the phone. The "not affiliated" notice is on every screen and sheet, and so is the experimental notice while that mode is on.
- **Files:** `ios/BankKit/` (everything except the screens), `ios/AgentPeBank/`, `ios/AgentPeBankUITests/`, `ios/README.md`, the `ios` job in `.github/workflows/ci.yml`.
- **Try it:** open `ios/AgentPeBank.xcodeproj` on a Mac.
- **Tests:** 24 in `BankKit`, all passing on Linux. Four of them run against a real switch: an agent shops with a debit every moment, the user stops the block, and the next debit is refused with `reserve.block.user_revocable`; the switch accepts the signed proof of a tap; a person's request is approved with the PIN; and AutoPay is stopped with the PIN. The UI test does the first of these through the screens.
- **Not run:** the app and its UI test in Xcode, because that needs a Mac. The screens were only type-checked against a stand-in for SwiftUI. See **Needs you**.
- **Choices:**
  - No third-party code in the app. On Linux only, the tests use Apple's own `swift-crypto`, because CryptoKit does not exist there.
  - AutoPay needs the PIN to stop, as in the web app. Blocks do not, so one tap is enough. Full delegations needed no PIN at first, and do since the circulars were read.
  - The UI test plays the agent through its own token, so it needs no language model and no key.
- **Limitations:** allowing something new, collect requests, AutoPay approvals and bound agents are only in the web bank app. The app asks you to sign in again after it is closed.

### Task 17. Hosted sandbox and docs

- **Built:** everything needed to put a public sandbox on Fly.io with a Neon database: settings for five apps, a deploy script, and GitHub workflows to deploy by hand and to reset the test accounts every night. Every public address limits how much each visitor can send. New docs: a quick start, a rules page made from the rulebook, a guide to the bridges, and a hosting guide.
- **Files:** `deploy/`, `.github/workflows/deploy.yml`, `.github/workflows/reset.yml`, `bridges/client/src/rate-limit.ts`, `store/proxy.ts`, `dashboard/nginx.conf.template`, `tools/rulebook/src/docs.ts`, `docs/quick-start.md`, `docs/rules.md`, `docs/bridges.md`, `docs/hosting.md`.
- **Try it:** follow `docs/quick-start.md`. For hosting, see **Needs you**.
- **Tests:** eleven new ones for the limits and for keeping `docs/rules.md` current. The quick start's commands were run as they stand. The deployment was rehearsed with the real images, the settings the deploy script passes, and the memory limits from `deploy/fly/`: a purchase from request to paid order, every limit, the reset, a switch that comes back on another address, and 25 seconds of steady payments in 512 MB. The ledger balanced.
- **All checks:** 127 switch tests, 98 unit tests and 52 end-to-end tests pass.
- **Not run:** Fly.io, Neon and the workflows themselves, because they need your accounts. Fly.io's own code accepted the settings files. Its private network uses IPv6, which the build machine does not have, so listening on IPv6 is untested.
- **Found by the rehearsal:** the switch's notices never reached the built store. Java's HTTP client asks for HTTP/2, and the store's server drops a request that asks. Orders completed anyway, because the store also asks the switch itself. Fixed, with a test.
- **Choices:**
  - The switch has no public address. Visitors reach it through the dashboard's `/api`, so there is one door to guard.
  - The limits are off unless they are set, so a local sandbox never refuses the test pack or a chaos run.
  - The nightly reset is a GitHub workflow, so the switch needs no timer of its own and you can also start it by hand.
- **Limitations:** visitors share the test accounts and can see what others type.

### Task 18. Release v1.0 and the final review

- **Built:** the final README, a script for the demo video, a draft of the article, version 1.0.0 and its changelog.
- **Files:** `README.md`, `docs/demo-script.md`, `docs/blog-draft.md`, `CHANGELOG.md`.
- **Tried:** the video's second and third scenes were run with the payment tools and no language model. The lost answer led to one late success, and the stopped block refused the next payment.

**Final review**

1. **Checks:** 127 switch tests, 98 unit tests and 52 end-to-end tests pass, with lint, types and the rulebook check. The Docker stack starts and passes the same requests CI makes. The 24 tests of the iPhone app's own code pass on Linux, four of them against the real switch.
2. **Ledger:** it balances after every suite, and after a longer run made for this review: 24 chaos runs with all six kinds of fault, 114 faults in total, and 1,095 journals without a reset. No payment was left pending.
3. **Rules:** all of them are enforced and tested, and `RuleCoverageTest` keeps it so. At the time of the review none was verified. See the source check below.
4. **Look-alikes:** no real logos, colours, names or screens. Every page has the notice.
5. **Secrets:** a scan of the whole history found only the documented test tokens and the idempotency keys in one report.
6. **Experimental mode:** off by default, and labelled on every screen, answer and report. Tests check this.
7. **Not tagged yet.** Three parts of this release have never run where they are meant to: CI on GitHub, the iPhone app in Xcode, and the demo agent with a real model. The last item under **Needs you** says when to tag.

### After Task 18. Rules checked against RBI

- **Built:** RBI's site could be opened for the first time. The four rules that quote it match it word for word and are now `verified`.
- **Source against default:** RBI says the first transaction under an e-mandate needs additional authentication, which may be combined with registration only if both are processed together. AgentPe let a first AutoPay debit through on the PIN given days earlier. The source wins, so the first debit now asks for the PIN. This is the new rule `autopay.first_debit_requires_afa`, also `verified`.
- **Files:** `rules/autopay.yaml`, `rules/upi-core.yaml`, `AutoPay.kt`, the bank app's approval list, `docs/open-questions.md` (OQ-9 and OQ-12), `docs/sources/manifest.json`.
- **Try it:** set up AutoPay in the bank app, then move the clock to the day before the first debit. It appears under "Waiting for you".
- **Tests:** 130 in the switch, 98 unit tests, 53 end-to-end tests and the iPhone app's 24 pass. With the rule switched off, its tests fail.
- **Limitations:** NPCI's site answers automated downloads with "Access Denied", so 27 of the 32 rules are still `secondary`. The iPhone app does not list AutoPay debits, so they are approved in the web bank app.

### After Task 18. On GitHub

- **Built:** the project is public on GitHub, and CI runs on every push to `main`.
- **First run:** the TypeScript checks, all end-to-end tests and the Docker stack passed. The switch's job stopped before its tests, because Maven Central answered "Too Many Requests", and passed on the next run.
- **Fixed:** the iPhone app's code did not compile on a Mac. One long expression in `Bank.swift` took Apple's compiler too long, although the same code builds on Linux. It is now built in typed steps.
- **iPhone app:** it now builds in Xcode, and its UI test passes on an iPhone 16e simulator with iOS 26.2. The test signs in, approves an agent's request and stops the agent while it shops.

### After Task 18. Real screens and a real agent run

- **Built:** a **Demo agent** workflow that runs the recorded goals and the test pack on GitHub with a key kept there, pictures of the iPhone app from every CI run, and drafts of the launch posts.
- **Files:** `.github/workflows/agent.yml`, `.github/workflows/ci.yml`, `docs/launch-posts.md`, the screens in `ios/AgentPeBank/`.
- **Fixed in the iPhone app**, all found by looking at the pictures: the "Live" label was cut to one letter, the first letters on the sign-in screen were clipped, the drag handle covered the "not affiliated" notice on the PIN sheet, **Stop** was blue like any other button, and icons stood away from their words.
- **Dark mode:** the simulator ignores a switch to dark mode while a test runs, so CI sets the mode first and runs the UI test twice, once in light and once in dark mode. The pictures showed white words on a pale blue **Approve** button, with a contrast of 2.4 to 1. It is now 5.8 to 1.
- **Tests:** the workflow's commands were rehearsed against a stand-in for the Claude API, which showed that the key does not end up in the results. Without a key, the workflow stops and says what to add.
- **Not run:** the workflow with a real key.

### After Task 18. A setup that costs nothing

- **Why:** the demo agent needed a paid API key and the public sandbox a paid server. Neither does now.
- **Built:** the demo agent runs on a free open model in Ollama, and only a model whose name starts with `claude-` uses the Claude API. A test checks that no other name ever sees a key. The **Demo agent** workflow runs the model on GitHub's servers, which are free for a public repository. A button in the README starts the sandbox in GitHub Codespaces.
- **Files:** `agents/demo/src/model.ts`, `.github/workflows/agent.yml`, `.devcontainer/`, `.github/workflows/codespaces.yml`.
- **Try it:** `agents/demo/README.md`, or open Actions, **Demo agent**, and press **Run workflow**.
- **Choice of model:** five open models tried four of the harder scenarios and the three recorded goals. gpt-oss:20b passed 3 of 4 and paid for all three goals. Gemma 4 E4B and Qwen 3.5 9B passed 2, Qwen 3.5 4B passed 1, and Granite 4 Tiny passed none.
- **Fixed, because a real agent ran into it:** every 404 from the switch read "No such path.", whatever was missing, and searching the shop for "Whole wheat atta (5 kg)", as the shop itself writes it, found nothing. The scripted agents never did either. With both fixed, the two smaller models did no better: Gemma passed 2 of 4 again, and Qwen 9B passed 1, with two attempts stopped after 20 minutes.
- **Full runs:** gpt-oss:20b passed 7, 9 and 10 of the 15 scenarios in three runs ([results and what went wrong](docs/baselines/demo-agent/README.md)). It paid once for each of the three recorded goals, within the budget. In a second recording it paid for two and gave up on the third, and in a third it paid for all of them again ([all three](docs/demo-runs/README.md)).
- **Fixed after the first full run:** the shop refused an empty `cart_id`, which the model sent ten times to start a new cart, and the refusal while a bank is down did not say that another try needs a new key.
- **Fixed after the second:** the agent was offered two ways to ask for a block, and got stuck on the shop's, which needs the user's payment address. Now it is offered only its own.
- **Fixed after the third:** `check_payment_status` with a made-up ID and the right order reference answered that there is no such payment, which could lead to paying twice after a lost answer. A shop category that does not exist gave an empty list. Both have tests, but no full run with the model since.
- **Limitations:** without a graphics card a purchase takes 4 to 20 minutes. Codespaces was tested by starting the same container on a GitHub server, not by opening a codespace.

### After Task 18. Rules checked against NPCI

- **Built:** the six NPCI documents behind the last 24 rules (OC-200, 201, 201B, 223, 228 and the Consolidated Circular of 18 September 2026) were read in full, from copies downloaded in a browser. 23 of the 24 rules hold with the same values and are now `verified`, each with its clause and an exact quote. The five older circulars are not on the Consolidated Circular's list of withdrawn ones, so they still apply.
- **Still not verified:** `reserve.block.pin_at_creation`. No circular names the PIN there; the notes report it from NPCI's product page. The three `registry.*` rules have only press reports behind them.
- **Quotes corrected:** the notes had cut the quote for `reserve.block.user_revocable` short: OC-200 lets a merchant's use case decide whether a block can be revoked. The Consolidated Circular settles it, because it asks for a way to revoke without that condition. `reserve.block.release_unused` pointed to the wrong paragraphs.
- **Source against roadmap and defaults.** The source wins, so three things changed, each with its own `verified` rule:
  - Device, software and AI profiles can hold only full delegation (`circle.software.full_only`). The roadmap asked for partial delegation too.
  - Ending a full delegation needs the PIN (`circle.full.lifecycle_requires_pin`). It took one tap before (OQ-8). A block still stops with one tap.
  - People cannot send each other collect requests (`upi.collect.p2m_only`).
- **New open question:** NPCI describes a debit from a block as started by the user's action in the merchant's app. Whether an agent acting for the user counts is not said (OQ-19).
- **Files:** `rules/`, `docs/open-questions.md`, `docs/sources/manifest.json`, `Circle.kt`, `Payments.kt`, `Api.kt`, the web and iPhone bank apps. The PDFs themselves are not in the repository.
- **Try it:** in the bank app, link the demo agent and press **Stop**. It asks for the PIN.
- **Tests:** 134 in the switch, 107 unit tests, 52 end-to-end tests and the iPhone app's 24 pass.
- **Fixed on the way:** the iPhone app's tests sometimes hung on Linux after their last check. Linux's version of Apple's networking library can lock up when a request is cancelled just as it ends. `Transport.swift` avoids that, on Linux only. 12 runs in a row then finished.

## Ideas

- Let the switch rest when nobody uses it, so a hosted database can sleep and fit Neon's free plan.

- A line on a public sandbox's pages that says visitors share it and when it resets.

- Payments started from the web bank app, to try person-to-person transfers without the API.

- A second rulebook profile with the ₹2,000 first-day figure, to test agents against both readings.

- A bank app screen where the user reads and signs an AP2 mandate.

- A payment token tool on the MCP server, so an MCP agent can also finish a UCP checkout.

- Start, stop and replay chaos runs from the dashboard.

- Let the test pack use someone's own shop in place of the demo grocer.

- Score UCP and AP2 purchases in the test pack.

- Let the product page scenarios and `revocation` check what was bought, so that giving up or buying the wrong things does not pass.
