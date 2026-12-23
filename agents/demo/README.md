# Demo shopping agent

Takes a goal such as "weekly groceries under ₹2,000, no sugar drinks", fills a cart, asks you to set money aside, pays, and reports. It uses the Claude API and only the public tools: the payment tools (`bridges/mcp`) and the shop's MCP tools.

Independent simulator, not affiliated with NPCI or any bank. All money is test money, but the Claude API costs real money.

## Run it

Start the sandbox with `docker compose up`, then:

```sh
cp .env.example .env   # add your ANTHROPIC_API_KEY
pnpm demo "Weekly groceries under ₹2,000, no sugar drinks"
```

Instead of a key you can sign in with `ant auth login` ([ant CLI](https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart)). The default model needs an API organization with 30-day data retention; set `AGENTPE_DEMO_MODEL` to use another one.

When the agent asks for money, open the bank app at http://localhost:5173/bank, sign in as `asha@agentpe` with PIN `1111`, and approve.

| Option              | What it does                                                              |
| ------------------- | ------------------------------------------------------------------------- |
| `--budget <rupees>` | The most to spend, if the goal does not say                               |
| `--stand-in`        | Approves blocks within the budget for you, as the sandbox user            |
| `--save <folder>`   | Writes the transcript and the ledger entries                              |
| `--record <folder>` | Resets the sandbox and runs the three goals in `src/goals.ts`, unattended |

## What keeps it careful

The prompt asks for careful behaviour, but these rules are in code (`src/guard.ts`), so they hold whatever the model reads or decides:

- **Budget.** It cannot ask for or spend more than the limit in the goal. Only the user can raise it, by answering `agree_budget`.
- **Only real orders.** It pays only for an order the shop returned, to that shop, for that exact total.
- **No double payment.** After a timeout or an unclear answer, it cannot send a second payment for that order. It can look the payment up or repeat the same request with the same key.

The agent never sees the user's PIN, and the switch checks every limit again.

## Tests

`pnpm test` checks the rules above. `pnpm e2e` runs the whole agent against a real switch, shop and payment tools, with a script in place of the model, so neither needs a key.
