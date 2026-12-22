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

Then open <http://localhost:5173>. The switch answers on <http://localhost:8080/healthz>.

## Rules and sources

Every limit lives in [`rules/`](rules) with its source, a quote and a confidence level. The switch reads its limits from there and refuses to start if a file is invalid. What the sources leave unclear is in [`docs/open-questions.md`](docs/open-questions.md).

## How it works

To be written as the pieces land.

## Test pack

Not built yet (planned for v1.0).

## Contributing

You need JDK 25, Node.js 22 or later, pnpm, and Docker.

```bash
cd switch && ./gradlew check
```

```bash
pnpm install && pnpm lint && pnpm typecheck && pnpm test
```

New limits need a source, a quote and a confidence level. If the value is not known, add it to the open questions instead.

## Licence

[Apache-2.0](LICENSE)
