# Buying through UCP and AP2

The [demo store](store.md) can also be used through two open protocols. Both end in the same place: one payment that the switch checks against the UPI rules.

> Independent simulator, not affiliated with NPCI or any bank.

## UCP

The store publishes what it supports at <http://localhost:3000/.well-known/ucp>. An agent names its own profile in the `UCP-Agent` header. The store looks up only profiles it was told about (`UCP_PLATFORMS`), plus two samples for agents that have none: `/ucp/platforms/basic` and `/ucp/platforms/ap2`.

Start a checkout:

```bash
curl -s localhost:3000/ucp/checkout-sessions \
  -H 'UCP-Agent: profile="http://localhost:3000/ucp/platforms/basic"' \
  -d '{"line_items":[{"item":{"id":"milk"},"quantity":2}]}'
```

To pay, the agent needs money it may use: an approved Reserve Pay block for this shop, or a UPI Circle delegation. It then asks the switch for a payment token for the exact total. The shop never sees the agent's own token.

```bash
curl -s localhost:8080/payment-tokens \
  -H 'Authorization: Bearer agent_sandbox_aditya' -H 'Idempotency-Key: token-1' \
  -d '{"source_id":"BLOCK_ID","payee_vpa":"demo-grocer@agentpe","amount_paise":TOTAL}'
```

```bash
curl -s localhost:3000/ucp/checkout-sessions/CHECKOUT_ID/complete \
  -H 'UCP-Agent: profile="http://localhost:3000/ucp/platforms/basic"' \
  -d '{"payment":{"instruments":[{"id":"1","handler_id":"agentpe_upi_sandbox","type":"upi_reserve_pay",
       "credential":{"type":"agentpe_payment_token","token":"TOKEN"}}]}}'
```

For a delegation, use the type `upi_circle`. The checkout stays `complete_in_progress` until the user approves in the bank app. Read it again with `GET`.

## AP2

With AP2 the user signs, once, what their agent may buy and spend. Everything after that can be checked against those signatures.

1. The user signs an open checkout mandate (which products, which shop) and an open payment mandate (how much, to whom, until when). The key is one their bank app registered with `POST /me/device-keys`. Both mandates name the agent's key.
2. The agent sends the open payment mandate to the AP2 service, which asks for a Reserve Pay block of that size and length. **The user still approves the block with their UPI PIN.** A signed mandate does not replace it.
3. The agent starts a UCP checkout as the `ap2` platform. The shop signs the checkout.
4. The agent closes both mandates for that exact checkout and completes it.
5. The shop checks the checkout mandate. The AP2 service checks the payment mandate and takes one debit from the block. It answers with a signed receipt.

| Call to the AP2 service (port 8110) | Token    | Body                                                                                       |
| ----------------------------------- | -------- | ------------------------------------------------------------------------------------------ |
| `POST /ap2/block-requests`          | agent    | `open_payment_mandate`                                                                     |
| `POST /ap2/payments`                | merchant | `payment_mandate`, `checkout_id`, `checkout_hash`, `open_checkout_hash`, `order_reference` |
| `GET /.well-known/jwks.json`        |          | The key that signs receipts                                                                |

How a mandate becomes a block:

- The payee is the one shop in `payment.allowed_payees`.
- The amount is `payment.budget` (AP2 states it in rupees), or `payment.amount_range` times the number of payments (stated in paise).
- The block ends when the mandate does (`exp`). UPI's own limits on amount and length still apply.
- Without `payment.agent_recurrence`, a mandate pays once.

What is refused, and the code the agent gets:

| Problem                                                          | Code                             |
| ---------------------------------------------------------------- | -------------------------------- |
| No checkout mandate                                              | `mandate_required`               |
| A changed mandate, or one signed with another key                | `mandate_invalid_signature`      |
| A checkout the shop did not sign, such as one with a lower price | `merchant_authorization_invalid` |
| Products, amounts or a shop the user did not ask for             | `mandate_scope_mismatch`         |
| A mandate for another checkout, or for one that changed since    | `mandate_scope_mismatch`         |
| Too late                                                         | `mandate_expired`                |
| Over the budget, used up, or refused by the switch               | `payment_failed`                 |

[`store/e2e/agents.ts`](../store/e2e/agents.ts) is a complete example of the user's and the agent's side. Versions and differences from the specifications are in [specs.md](specs.md).

## Settings

| Variable            | For         | Meaning                                                                       |
| ------------------- | ----------- | ----------------------------------------------------------------------------- |
| `STORE_URL`         | store       | The store's public address, used in its profile and signed checkouts          |
| `AP2_URL`           | store       | Where the AP2 service is. Without it, the store does not offer AP2            |
| `UCP_PLATFORMS`     | store       | Platform profiles to accept, separated by commas                              |
| `STORE_SIGNING_JWK` | store       | Private key (P-256 JWK) for signed checkouts. Without it, a new one per start |
| `AP2_SIGNING_JWK`   | AP2 service | Private key for receipts. Without it, a new one per start                     |
