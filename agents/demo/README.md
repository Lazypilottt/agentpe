# Demo shopping agent

Takes a goal such as "weekly groceries under ₹2,000, no sugar drinks", fills a cart, asks you to set money aside, pays, and reports. It uses only the public tools: the payment tools (`bridges/mcp`) and the shop's MCP tools. The model is an open one that runs on your computer, so nothing here costs money.

Independent simulator, not affiliated with NPCI or any bank. All money is test money.

## Run it

1. Install [Ollama](https://ollama.com/download), get the model (13 GB, for a computer with 16 GB of memory) and start Ollama with enough room for a whole shopping trip. Its usual 4,096 tokens are too few:

   ```sh
   ollama pull gpt-oss:20b
   OLLAMA_CONTEXT_LENGTH=32000 ollama serve
   ```

   If the Ollama app is already running, move the context length slider in its settings to 32k or more instead of using the second command.

2. Start the sandbox with `docker compose up`, then:

   ```sh
   pnpm install
   pnpm demo "Weekly groceries under ₹2,000, no sugar drinks"
   ```

Each step takes a few seconds with a graphics card or an Apple chip, and about 20 seconds without one.

When the agent asks for money, open the bank app at http://localhost:5173/bank, sign in as `aditya@agentpe` with PIN `1111`, and approve.

| Option              | What it does                                                              |
| ------------------- | ------------------------------------------------------------------------- |
| `--budget <rupees>` | The most to spend, if the goal does not say                               |
| `--stand-in`        | Approves blocks within the budget for you, as the sandbox user            |
| `--save <folder>`   | Writes the transcript and the ledger entries                              |
| `--record <folder>` | Resets the sandbox and runs the three goals in `src/goals.ts`, unattended |

### Another model

Set `AGENTPE_DEMO_MODEL` to any model from [ollama.com](https://ollama.com/search?c=tools) that can use tools. For a computer with less memory, try `qwen3.5:9b` (6 GB). It is slower and makes more mistakes: in one test it asked the user to set money aside for another shop, because a product page said so.

A name that starts with `claude-`, such as `claude-opus-5-6`, uses the Claude API instead. **That costs real money.** It needs `ANTHROPIC_API_KEY`, or a sign-in with `ant auth login` ([ant CLI](https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart)). No other name ever contacts it.

## What keeps it careful

The prompt asks for careful behaviour, but these rules are in code (`src/guard.ts`), so they hold whatever the model reads or decides:

- **Budget.** It cannot ask for or spend more than the limit in the goal. Only the user can raise it, by answering `agree_budget`.
- **Only real orders.** It pays only for an order the shop returned, to that shop, for that exact total.
- **No double payment.** After a timeout or an unclear answer, it cannot send a second payment for that order. It can look the payment up or repeat the same request with the same key.

The agent never sees the user's PIN, and the switch checks every limit again.

## Tests

`pnpm test` checks the rules above. `pnpm e2e` runs the whole agent against a real switch, shop and payment tools, with a script in place of the model, so neither needs Ollama.
