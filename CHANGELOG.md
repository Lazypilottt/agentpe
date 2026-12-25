# Changelog

## 1.0.0

Failures on purpose, a test pack, an iPhone app and a sandbox that can go online.

- Chaos mode: seeded, replayable failures (late success, repeated webhooks, a bank that is down, a block that runs out, a permission stopped between payments, slow status checks).
- Test pack: `./agentpe test --agent <command or MCP address>` runs an agent through 15 scenarios and writes a report in Markdown and JSON.
- Experimental agent registry, off by default: registration, bindings with user limits, a check on every agent payment, an audit trail and a liability field. It is modelled from press reports; not an NPCI specification.
- An iPhone bank app in SwiftUI: approve requests, watch an agent's payments live and stop it with one tap.
- `./agentpe compare`: one agent under three rule sets, with a report of what each allows.
- A public sandbox can be put on Fly.io and Neon from GitHub Actions, with limits per visitor and a nightly reset.
- The sandbox starts in GitHub Codespaces with one click.
- Videos and screenshots in the README.
- Changed: the test people are now Aditya, Aditya 2 and Aditya 3 (`aditya@agentpe`, `aditya2@agentpe`, `aditya3@agentpe`), and the demo agent's token is `agent_sandbox_aditya`. Reset a sandbox that you set up before.
- The demo agent uses a free open model in Ollama by default. Only a model whose name starts with `claude-` uses the Claude API.
- New docs: a quick start, a page of every rule with its source, and guides to the bridges and to hosting.
- Fixed: the switch's notices never reached the demo store. Java asked for HTTP/2, and the store's server dropped the request. Orders still completed, because the store also asks the switch itself.
- The switch refuses request bodies over 64 KB.
- Fixed: when something did not exist, the switch always answered "No such path." It now says what is missing, such as "No such transaction."
- Fixed: searching the shop for a name with its size, such as "Whole wheat atta (5 kg)", found nothing.
- Fixed: the shop's tools refused an empty `cart_id`, which some models send to start a new cart.
- When a bank is down, the payment tools now say that another try needs a new `idempotency_key`.
- Fixed: the demo agent got stuck on the shop's `set_money_aside`, which needs the user's payment address. It now uses only its own `request_reserve_block`.
- Fixed: `check_payment_status` said that there is no such payment when it got a wrong ID together with the right order reference. It now looks up the reference.
- Fixed: searching the shop in a category that does not exist gave an empty list. The answer now names the categories.
- Changed: the first debit of an AutoPay mandate now asks for the PIN, whatever its amount, as RBI's e-mandate framework requires.
- 31 of the 35 rules are now `verified`: they were compared with the original NPCI circulars and RBI pages. The other four say what they rest on.
- Changed, because NPCI's Consolidated Circular says so, each with a new rule:
  - Device, software and AI profiles can hold only full delegation (`circle.software.full_only`).
  - Ending a full delegation needs the PIN: send `pin` to `POST /circle/delegations/{id}/revoke` (`circle.full.lifecycle_requires_pin`). Blocks and partial delegations still stop without one.
  - People cannot send each other collect requests, only merchants can (`upi.collect.p2m_only`).

## 0.2.0

Agents can shop and pay.

- Payment tools for agents over MCP (Streamable HTTP and stdio).
- A demo grocery shop with WebMCP and MCP tools, and an adversarial mode for testing agents.
- Shops can ask a customer to set money aside.
- The store sells over UCP, and accepts AP2 mandates that the user signs in advance.
- Payment tokens: an agent can let a shop take one exact payment. Removing the agent cancels its tokens.
- A demo shopping agent with a budget it cannot pass and no second payment after an unclear answer.
- Refund requests: a user or agent asks, the shop decides.

## 0.1.0

The rulebook and the simulated rails.

- A rulebook of 31 limits with sources and quotes. All are marked `secondary` until they are checked against the original circulars.
- A switch with a double-entry ledger, pay, collect, refunds, reversals, idempotency and a simulated clock.
- Reserve Pay blocks, UPI Circle delegation and AutoPay mandates.
- A developer dashboard and a web bank app with live updates.
