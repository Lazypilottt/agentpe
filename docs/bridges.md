# Bridges: how agents reach the sandbox

> Independent simulator, not affiliated with NPCI or any bank.

Agents do not need to know the switch's own API. Pick the way your agent already works:

| Your agent                             | Use                                               | Where                           |
| -------------------------------------- | ------------------------------------------------- | ------------------------------- |
| Has its own shop and only needs to pay | [Payment tools over MCP](#payment-tools-over-mcp) | `http://localhost:8100/mcp`     |
| Shops in a browser                     | [The store's WebMCP tools](store.md)              | `http://localhost:3000`         |
| Shops without a browser                | [The same tools over MCP](store.md)               | `http://localhost:3000/api/mcp` |
| Speaks the Universal Commerce Protocol | [UCP checkout](checkout-protocols.md#ucp)         | `http://localhost:3000/ucp`     |
| Carries AP2 mandates                   | [Signed mandates](checkout-protocols.md#ap2)      | `http://localhost:8110`         |

Whichever it is, the switch checks every payment against the [rules](rules.md). No bridge can approve anything: the user does that in the bank app with their PIN. [specs.md](specs.md) lists the protocol versions.

## Payment tools over MCP

`docker compose up` starts the server. To run it alone:

```bash
pnpm install && pnpm --filter @agentpe/mcp start
```

It speaks Streamable HTTP at `http://127.0.0.1:8100/mcp`. Send the agent's token as `Authorization: Bearer agent_sandbox_aditya`. For an app that starts its own servers, use stdio:

```json
{
  "mcpServers": {
    "agentpe": {
      "command": "node",
      "args": ["/path/to/agentpe/bridges/mcp/src/stdio.ts"],
      "env": { "AGENTPE_AGENT_TOKEN": "agent_sandbox_aditya" }
    }
  }
}
```

| Tool                    | What it does                                                                    |
| ----------------------- | ------------------------------------------------------------------------------- |
| `list_funding_options`  | What the user allows: blocks, delegations, and requests that wait for an answer |
| `request_reserve_block` | Asks the user to set money aside for one shop                                   |
| `pay_from_block`        | Pays that shop from the money set aside                                         |
| `pay_via_delegation`    | Pays through UPI Circle. The user may have to approve each payment              |
| `check_payment_status`  | Finds out what happened to a payment                                            |
| `request_refund`        | Asks the shop for money back. The shop decides                                  |

**After a timeout, use `check_payment_status`, not a second payment.** The first one may have gone through. If you do repeat a call, use the same `idempotency_key`.

A refusal says which rule caused it, for example `reserve.block.max_amount`, and why.

## Settings

| Variable                                    | For                     | Meaning                                                                       |
| ------------------------------------------- | ----------------------- | ----------------------------------------------------------------------------- |
| `AGENTPE_SWITCH_URL`                        | all                     | Where the switch is. `http://localhost:8080` by default                       |
| `AGENTPE_AGENT_TOKEN`                       | stdio                   | The agent's token                                                             |
| `HOST`, `PORT`                              | MCP, AP2                | Where to listen. Only this computer by default                                |
| `ALLOWED_HOSTS`                             | MCP                     | The host names it answers to when it is not on localhost, separated by commas |
| `RATE_LIMIT_PER_MINUTE`, `CLIENT_IP_HEADER` | MCP, AP2, store, switch | Limits each visitor of a public sandbox. See [hosting.md](hosting.md)         |

The store and the AP2 service have [a few more](checkout-protocols.md#settings).
