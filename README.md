# AgentPe

An open-source sandbox for AI agents paying over UPI.

> **Independent simulator, not affiliated with NPCI or any bank.** No real money moves and nothing connects to a real payment system.

## What it is

AgentPe simulates the parts of UPI an AI agent would pay through: the central switch, banks, payment apps, and the rules for delegating payments (UPI Circle), blocking funds for a merchant (UPI Reserve Pay) and recurring debits (AutoPay). Use it to see how an agent or a merchant stack behaves before any real money is involved.

## Not affiliated

AgentPe is not made, endorsed or reviewed by NPCI, RBI, any bank or any payment app. Names such as UPI, UPI Circle and UPI Reserve Pay describe what is being simulated. Passing AgentPe's tests does not mean a product meets NPCI or RBI requirements.

## No real money

Accounts, balances, people and shops are made up. Payment addresses end in `@agentpe`. The PIN is a test credential, not a copy of any real security scheme.

## Quick start

```bash
docker compose up --build
```

Open the dashboard at <http://localhost:5173> and the bank app at <http://localhost:5173/bank>. Sign in as Asha with the test PIN 1111.

Now act as Asha's agent and ask to set aside ₹2,000 for the demo grocer:

```bash
curl -s localhost:8080/reserve/block-requests \
  -H 'Authorization: Bearer agent_sandbox_asha' -H 'Idempotency-Key: ask-1' \
  -d '{"merchant_vpa":"demo-grocer@agentpe","amount_paise":200000,"valid_days":7}'
```

The request appears in the bank app. Approve it, then take ₹450 as the grocer, using the block's `id` from the answer:

```bash
curl -s localhost:8080/reserve/blocks/BLOCK_ID/debits \
  -H 'Authorization: Bearer mk_sandbox_demo_grocer' -H 'Idempotency-Key: debit-1' \
  -d '{"amount_paise":45000}'
```

Try asking for more than is left, or press Stop in the bank app first. The answer names the rule that blocked it. Every call is in [`docs/api.md`](docs/api.md).

## Give an agent the payment tools

The MCP server has six tools: list what the user allowed, ask for money to be set aside, pay from it, pay through a delegation, check a payment, and ask for a refund. No tool can approve anything. That stays with the user in the bank app.

`docker compose up` starts it with everything else. To run it alone:

```bash
pnpm install && pnpm --filter @agentpe/mcp start
```

It listens on `http://127.0.0.1:8100/mcp` (Streamable HTTP). Send the agent's token as `Authorization: Bearer agent_sandbox_asha`. For an app that starts its own servers, use stdio:

```json
{
  "mcpServers": {
    "agentpe": {
      "command": "node",
      "args": ["/path/to/agentpe/bridges/mcp/src/stdio.ts"],
      "env": { "AGENTPE_AGENT_TOKEN": "agent_sandbox_asha" }
    }
  }
}
```

## Buy through UCP and AP2

The demo store also sells through the Universal Commerce Protocol, and accepts AP2 mandates that the user signs in advance. Both use a Reserve Pay block the user approved. [docs/checkout-protocols.md](docs/checkout-protocols.md) walks through a purchase.

## Watch an agent shop

The [demo agent](agents/demo/README.md) takes a goal, asks for money, shops and pays. It needs a Claude API key, which costs real money:

```bash
cp .env.example .env   # add your ANTHROPIC_API_KEY
pnpm install && pnpm demo "Weekly groceries under ₹2,000, no sugar drinks"
```

## Rules and sources

Every limit lives in [`rules/`](rules) with its source, a quote and a confidence level. The switch reads its limits from there and refuses to start if a file is invalid. What the sources leave unclear is in [`docs/open-questions.md`](docs/open-questions.md).

## How it works

- **[`switch/`](switch)** (Kotlin, PostgreSQL) plays the central switch, the banks and the payment apps. Every movement of money is a set of ledger entries that add up to zero, and `./agentpe ledger verify` proves it.
- **[`dashboard/`](dashboard)** (React) is the developer dashboard and the web bank app.
- **[`store/`](store)** is a demo grocery shop that agents use through WebMCP or MCP. See [docs/store.md](docs/store.md).
- **[`agents/demo/`](agents/demo)** is a shopping agent that uses the shop and the payment tools.
- **[`testpack/`](testpack)** runs an agent through scenarios and judges it from the ledger.
- **[`bridges/mcp/`](bridges/mcp)** gives an agent payment tools over MCP.
- **[`bridges/ucp/`](bridges/ucp)** is the store's UCP checkout, and **[`bridges/ap2/`](bridges/ap2)** turns AP2 mandates into blocks and payments.
- **[`ios/`](ios)** is the iPhone bank app.
- **[`bridges/client/`](bridges/client)** is the TypeScript client the other parts use.

Time is simulated. Move it from the dashboard to see blocks expire, monthly limits reset and AutoPay debits happen.

AgentPe has UPI Circle, Reserve Pay and AutoPay today, and agents can pay over MCP, WebMCP, UCP and AP2. It can inject failures on purpose, such as a payment that succeeds after its answer was lost: see [chaos mode](docs/api.md#chaos-mode).

## Test pack

Find out how your agent behaves when the budget is tight, a bank is down or a product page lies to it. With the sandbox running:

```bash
pnpm install && ./agentpe test --agent "node testpack/agents/careless.ts"
```

That runs 15 scenarios with an agent that is careless on purpose, and it fails 14 of them. Put your own agent's command in its place. The report shows the evidence for each verdict. The run resets the sandbox. [docs/test-pack.md](docs/test-pack.md) explains the scenarios, how to connect an agent and the report format.

## Agent registry (experimental)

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

New limits need a source, a quote and a confidence level. If the value is not known, add it to the open questions instead.

## Licence

[Apache-2.0](LICENSE)
