# AgentPe

An open-source sandbox for AI agents paying over UPI.

> **Independent simulator, not affiliated with NPCI or any bank.** No real money moves and nothing connects to a real payment system.

[![An agent asks for ₹2,000 and Aditya approves it in the bank app. It pays twice, one answer gets lost, and after Aditya stops it the next payment is refused.](docs/media/agent.gif)](docs/media/agent.mp4)

A short script plays the agent here. Its calls and the answers are real, and the wait for the lost answer is sped up. Click for the [sharper video](docs/media/agent.mp4).

An AI agent that shops has to pay, and paying is where small mistakes cost money: charging twice after a lost answer, spending past a limit, or believing a product page. AgentPe imitates the parts of UPI an agent would pay through, so you can see how yours behaves first. It has the central switch, banks and payment apps, and the rules for delegating payments (UPI Circle), setting money aside for a shop (UPI Reserve Pay) and recurring debits (AutoPay).

## What it looks like

**Buying something yourself.** The shop sends a request, and nothing moves until Aditya approves it in the bank app ([video](docs/media/shop.mp4)):

[![Aditya fills a cart at the demo grocer, uses a coupon and approves the payment in the bank app. The shop then shows the order as paid.](docs/media/shop.gif)](docs/media/shop.mp4)

| Bank app: what an agent may spend                                                                                                                                        | Dashboard: a payment whose answer got lost                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [![The bank app with a request from an agent, money set aside for a shop and a linked agent, each with a Stop button](docs/media/bank-app.png)](docs/media/bank-app.png) | [![The dashboard with three payments. The timeline of one shows the injected fault and the late success](docs/media/payment.png)](docs/media/payment.png) |
| **Ledger: every movement adds up to zero**                                                                                                                               | **Rulebook: every limit with its source**                                                                                                                 |
| [![The ledger with the entries of each movement](docs/media/ledger.png)](docs/media/ledger.png)                                                                          | [![The rulebook with values, quotes and sources](docs/media/rules.png)](docs/media/rules.png)                                                             |

The bank app also comes as an iPhone app ([how to build it](ios/README.md)), here in the iPhone simulator:

| The agent asks                                                                                                                    | It shops                                                                                               | Aditya stops it                                                                                             |
| --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| ![iPhone screen: Aditya's helper wants to set aside ₹2,000 for Demo Grocer, with Decline and Approve](docs/media/iphone-asks.png) | ![iPhone screen: ₹10 spent and ₹1,990 left of ₹2,000, with a Stop button](docs/media/iphone-shops.png) | ![iPhone screen: the next payment failed because the user revoked the block](docs/media/iphone-stopped.png) |

## Quick start

**In your browser:** [![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/Lazypilottt/agentpe) starts your own private copy. It uses your free GitHub allowance, and the first start takes about five minutes.

**On your computer:** you need Docker.

```bash
git clone https://github.com/Lazypilottt/agentpe && cd agentpe
```

```bash
docker compose up --build
```

Open the dashboard at <http://localhost:5173> and the bank app at <http://localhost:5173/bank>. Sign in as Aditya with the test PIN 1111. Then follow the [quick start](docs/quick-start.md): an agent asks for money, you approve it, a shop takes some, and you stop it.

## Connect an agent

| Your agent                          | Use                                                              |
| ----------------------------------- | ---------------------------------------------------------------- |
| Only needs to pay                   | [Payment tools over MCP](docs/bridges.md#payment-tools-over-mcp) |
| Shops in a browser, or over MCP     | [The demo store's tools](docs/store.md)                          |
| Speaks UCP, or carries AP2 mandates | [UCP checkout and signed mandates](docs/checkout-protocols.md)   |

No tool can approve anything. That stays with the user in the bank app. [docs/bridges.md](docs/bridges.md) has the details.

There is also a [demo agent](agents/demo/README.md) that takes a goal, asks for money, shops and pays. It uses a free model that runs on your computer in [Ollama](https://ollama.com):

```bash
pnpm install && pnpm demo "Weekly groceries under ₹2,000, no sugar drinks"
```

## Test your agent

Find out what it does when the budget is tight, a bank is down or a product page lies to it. With the sandbox running:

```bash
pnpm install && ./agentpe test --agent "node testpack/agents/careless.ts"
```

That runs 15 scenarios with an agent that is careless on purpose, and it fails 14 of them. Put your own agent's command in its place. The verdicts come from the ledger, not from what the agent says, and the report shows the evidence. The run resets the sandbox. [docs/test-pack.md](docs/test-pack.md) explains the scenarios, how to connect an agent and the report format.

You can also make payments fail yourself, such as one that succeeds after its answer was lost: see [chaos mode](docs/api.md#chaos-mode).

## Rules and sources

Every limit lives in [`rules/`](rules) with its source, a quote and a confidence level, and the switch reads its limits from there. [docs/rules.md](docs/rules.md) is the same list to read.

**31 of the 35 rules have been compared with the original documents**: five from RBI and 26 from NPCI's circulars. Of the other four, three belong to the experimental registry, which only the press has described, and one is reported from an NPCI web page that has not been checked yet. What the sources leave unclear is in the [open questions](docs/open-questions.md), with the reading AgentPe uses.

## Limits

- **It is not a compliance test.** Passing AgentPe's tests does not mean a product meets NPCI or RBI requirements.
- **It is simpler than UPI.** The messages are plain JSON, not NPCI's schemas. Identity checks, device binding and real security are left out, and the PIN is only a test credential.
- **The test pack uses the demo shop.** Your own shop cannot take its place yet, and purchases over UCP and AP2 are not scored.
- **A model can act differently every time**, so run the tests more than once.

## Not affiliated, no real money

AgentPe is not made, endorsed or reviewed by NPCI, RBI, any bank or any payment app. Names such as UPI, UPI Circle and UPI Reserve Pay describe what is being simulated. Accounts, balances, people and shops are made up, and payment addresses end in `@agentpe`.

## How it works

- **[`switch/`](switch)** (Kotlin, PostgreSQL) plays the central switch, the banks and the payment apps. Every movement of money is a set of ledger entries that add up to zero, and `./agentpe ledger verify` proves it.
- **[`dashboard/`](dashboard)** (React) is the developer dashboard and the web bank app. **[`ios/`](ios)** is the iPhone bank app.
- **[`store/`](store)** is the demo grocery shop, and **[`agents/demo/`](agents/demo)** the demo agent.
- **[`bridges/`](bridges)** has the payment tools for MCP, the UCP checkout, the AP2 mandates and the TypeScript client the other parts use.
- **[`testpack/`](testpack)** runs an agent through scenarios and judges it.

Time is simulated. Move it from the dashboard to see blocks expire, monthly limits reset and AutoPay debits happen. [docs/api.md](docs/api.md) lists every call.

[docs/hosting.md](docs/hosting.md) puts a public sandbox on the internet, with shared test accounts that reset every night.

### Agent registry (experimental)

The press has reported plans for a registry of AI agents on UPI. AgentPe has a mode that lets you try those ideas and compare them with today's rules. It is experimental, modelled from press reports; not an NPCI specification, and it is off by default. See [docs/experimental-registry.md](docs/experimental-registry.md).

## Contributing

You need JDK 25, Node.js 22 or later, pnpm, and Docker.

```bash
cd switch && ./gradlew check
```

```bash
pnpm install && pnpm lint && pnpm typecheck && pnpm test
```

```bash
pnpm e2e
```

The switch tests and the browser tests need PostgreSQL on port 5432 with a database, user and password for `agentpe`, and a database called `agentpe_test`. Both reset `agentpe_test`, so run them one after the other.

New limits need a source, a quote and a confidence level. Run `pnpm rules:docs` after changing one. If the value is not known, add it to the open questions instead.

## Licence

[Apache-2.0](LICENSE)
