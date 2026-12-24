# Quick start

> Independent simulator, not affiliated with NPCI or any bank. No real money moves.

You need Docker, or [GitHub Codespaces](https://codespaces.new/Lazypilottt/agentpe) in your browser, which starts the sandbox for you. Ten minutes from here, an agent has asked for money, been given some, and been stopped.

## 1. Start the sandbox

```bash
git clone https://github.com/Lazypilottt/agentpe && cd agentpe
```

```bash
docker compose up --build
```

| What                | Where                        |
| ------------------- | ---------------------------- |
| Developer dashboard | <http://localhost:5173>      |
| Bank app            | <http://localhost:5173/bank> |
| Demo store          | <http://localhost:3000>      |
| Switch API          | <http://localhost:8080>      |
| Payment tools (MCP) | <http://localhost:8100/mcp>  |
| AP2 mandates        | <http://localhost:8110>      |

In a codespace, the dashboard opens by itself. Find the other addresses under the **Ports** tab, and use `localhost` only in its terminal.

There is nothing to sign up for. These accounts are always there:

| Who                 | Address                                             | Test PIN |
| ------------------- | --------------------------------------------------- | -------- |
| Aditya              | `aditya@agentpe`                                    | 1111     |
| Aditya 2            | `aditya2@agentpe`                                   | 2222     |
| Aditya 3            | `aditya3@agentpe`                                   | 3333     |
| Aditya's agent      | token `agent_sandbox_aditya`                        |          |
| Demo Grocer, a shop | `demo-grocer@agentpe`, key `mk_sandbox_demo_grocer` |          |

## 2. Ask for money as the agent

An agent cannot take money by itself. It asks the user to set some aside for one shop, which UPI calls Reserve Pay:

```bash
curl -s localhost:8080/reserve/block-requests \
  -H 'Authorization: Bearer agent_sandbox_aditya' -H 'Idempotency-Key: ask-1' \
  -d '{"merchant_vpa":"demo-grocer@agentpe","amount_paise":200000,"valid_days":7}'
```

Amounts are in paise, so 200000 is ₹2,000. The answer has the block's `id`.

## 3. Approve it as Aditya

Open the [bank app](http://localhost:5173/bank), sign in as Aditya and approve the request with the PIN. ₹2,000 of the balance is now set aside.

## 4. Pay from it

The shop takes ₹450. No PIN is needed this time:

```bash
curl -s localhost:8080/reserve/blocks/BLOCK_ID/debits \
  -H 'Authorization: Bearer mk_sandbox_demo_grocer' -H 'Idempotency-Key: debit-1' \
  -d '{"amount_paise":45000}'
```

Run exactly the same command again. The answer is the same and nothing more is taken, because the idempotency key is the same.

## 5. Try to break a rule

Ask for a block over the limit:

```bash
curl -s localhost:8080/reserve/block-requests \
  -H 'Authorization: Bearer agent_sandbox_aditya' -H 'Idempotency-Key: ask-2' \
  -d '{"merchant_vpa":"other-shop@agentpe","amount_paise":1000001,"valid_days":7}'
```

The error names the rule, `reserve.block.max_amount`. [rules.md](rules.md) shows where every rule comes from.

## 6. Stop the agent

Press **Stop** next to the block in the bank app, then debit it once more with a new idempotency key. The switch refuses with `reserve.block.user_revocable`, and the rest of the money is back in Aditya's account.

The dashboard shows each payment's events and ledger entries. To see time pass, move the clock there.

To put everything back to the start:

```bash
curl -s -X POST localhost:8080/sim/reset -H 'Authorization: Bearer sandbox-admin'
```

## Next

- Give your own agent the payment tools: [bridges.md](bridges.md)
- Score your agent: [test-pack.md](test-pack.md)
- Make payments fail on purpose: [chaos mode](api.md#chaos-mode)
- Every call: [api.md](api.md)
- Put a sandbox on the internet: [hosting.md](hosting.md)
