# Switch API

> Independent simulator, not affiliated with NPCI or any bank. Names such as `ReqPay` are borrowed from UPI to make the flow easy to recognise. The messages are simplified JSON, not NPCI's schemas.

The switch answers on `http://localhost:8080`. The dashboard proxies it at `/api`.

## Basics

- **Money** is whole paise: `12550` is ₹125.50. Currency is always INR.
- **Times** are UTC in the API. Days and months follow Indian Standard Time.
- **Every change needs an `Idempotency-Key` header.** Sending the same key again returns the first answer, with `Idempotent-Replayed: true`, and never moves money twice. The same key with a different request gets a 409. Signing in and resetting the sandbox are the two exceptions.
- **After a timeout, check before you pay again.** Call `GET /upi/ReqChkTxn/{id}`, or repeat the request with the same key.

## Who can call what

Send a token as `Authorization: Bearer <token>`. Reading needs no token.

| Token            | Can do                                                                                               | Local value                      |
| ---------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------- |
| Bank app session | Everything that needs the user: PINs, approvals, stopping permissions. From `POST /auth/sign-in`.    | asha 1111, ravi 2222, meera 3333 |
| Agent token      | Ask for blocks and approvals, and spend within what the user allowed. It can never approve anything. | `agent_sandbox_asha`             |
| Merchant API key | Collect requests, refunds, debits from blocks made for that merchant.                                | `mk_sandbox_demo_grocer`         |
| Admin token      | The clock, switches, banks, people and shops under `/sim`.                                           | `sandbox-admin`                  |

## Errors

```json
{
  "error": {
    "code": "rule_violation",
    "message": "₹1,00,000.01 is over the ₹1,00,000 limit for one payment.",
    "rule_violation": "upi.per_txn_cap"
  }
}
```

`rule_violation` is the ID of a rule in [`rules/`](../rules). It is missing when no rulebook rule was involved, such as `insufficient_funds`.

A refused payment is recorded, so the answer also has `result` and `transaction`:

| `result`         | HTTP | Meaning                                                                   |
| ---------------- | ---- | ------------------------------------------------------------------------- |
| `SUCCESS`        | 200  | The payee has the money.                                                  |
| `PENDING`        | 202  | The payer was debited and the payee's bank has not answered. Check later. |
| `NEEDS_APPROVAL` | 202  | Nothing moved. The user has to answer in the bank app first.              |
| `FAILURE`        | 422  | Refused (`failed`) or returned to the payer (`reversed`).                 |

## Payments

| Call                                              | Token            | Body                                                                       |
| ------------------------------------------------- | ---------------- | -------------------------------------------------------------------------- |
| `POST /auth/sign-in`                              | none             | `vpa`, `pin`                                                               |
| `POST /upi/ReqPay`                                | user             | `payee_vpa`, `amount_paise`, `pin`, `client_ref?`, `note?`                 |
| `POST /upi/ReqCollect`                            | merchant or user | `payer_vpa`, `amount_paise`, `client_ref?`, `note?`, `expires_in_minutes?` |
| `GET /upi/collects/{id}`                          | any              |                                                                            |
| `POST /upi/collects/{id}/approve`                 | user             | `pin`                                                                      |
| `POST /upi/collects/{id}/decline`                 | user             |                                                                            |
| `POST /upi/ReqRefund`                             | merchant         | `original_txn_id`, `amount_paise?` (everything left if missing), `note?`   |
| `GET /upi/ReqChkTxn/{id}`                         | any              |                                                                            |
| `GET /transactions?client_ref=&source_id=&limit=` | any              |                                                                            |
| `GET /transactions/{id}`                          | any              | Also `/events` and `/journals` under it.                                   |

### Refund requests

A user or their agent can ask for a refund. The shop decides, or accepts at once if its `refund_policy` is `auto`.

| Call                                | Token         | Body                                 |
| ----------------------------------- | ------------- | ------------------------------------ |
| `POST /refund-requests`             | user or agent | `txn_id`, `amount_paise?`, `reason?` |
| `POST /refund-requests/{id}/accept` | merchant      | Also `/decline`.                     |
| `GET /refund-requests`, `/{id}`     | any of them   | The list shows only your own.        |

A payment goes `created` → `pending` → `success`, `late_success` or `reversed`, or straight from `created` to `failed`.

## Reserve Pay

| Call                                | Token             | Body                                                                                                                                                    |
| ----------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /reserve/blocks`              | user              | `merchant_vpa`, `amount_paise`, `valid_days`, `pin`, `note?`                                                                                            |
| `POST /reserve/block-requests`      | agent or merchant | The same without `pin`. The user then approves or declines. A merchant gives `payer_vpa` instead of `merchant_vpa`, and the block is always for itself. |
| `POST /reserve/blocks/{id}/approve` | user              | `pin`                                                                                                                                                   |
| `POST /reserve/blocks/{id}/decline` | user              |                                                                                                                                                         |
| `POST /reserve/blocks/{id}/revoke`  | user              |                                                                                                                                                         |
| `POST /reserve/blocks/{id}/debits`  | merchant or agent | `amount_paise`, `payee_vpa` (agents only), `client_ref?`, `note?`                                                                                       |
| `GET /reserve/blocks`, `/{id}`      | any               | With an agent token, only that user's blocks.                                                                                                           |

## UPI Circle

| Call                                            | Token       | Body                                                                                                                                        |
| ----------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /me/agents`                               | user        | `name`. The answer has the agent's token, shown once.                                                                                       |
| `POST /circle/delegations`                      | user        | `secondary_type` (person, device, software, ai), `secondary`, `mode` (full, partial), `pin`, `per_txn_limit_paise?`, `monthly_limit_paise?` |
| `POST /circle/delegations/{id}/revoke`          | user        |                                                                                                                                             |
| `POST /circle/delegations/{id}/payments`        | the profile | `payee_vpa`, `amount_paise`, `user_action_token?`, `client_ref?`, `note?`                                                                   |
| `POST /circle/delegations/{id}/action-requests` | the profile | The same without the token. Asks the user to tap approve.                                                                                   |
| `GET /circle/approvals/{id}`                    | any         |                                                                                                                                             |
| `POST /circle/approvals/{id}/approve`           | user        | `pin` for partial delegation, `user_action_token` for software                                                                              |
| `POST /circle/approvals/{id}/decline`           | user        |                                                                                                                                             |

### Proof of a user action

Device, software and AI profiles can pay only after the user acts (`circle.software.explicit_user_action`). The proof is a JWT signed with ES256:

- `kid` in the header is the ID returned by `POST /me/device-keys`, which registers the `x` and `y` of a P-256 public key. Only a signed-in user can register one. Anyone can read it at `GET /device-keys/{id}`, to check what a user signed.
- `aud` is `agentpe-switch`, `sub` is the user's ID, and `jti` is unique. Each token works once.
- `iat` and `exp` are in simulated time, at most five minutes apart.
- `delegation_id`, `payee_vpa` and `max_amount_paise` say what the user agreed to.

### Payment tokens

These belong to the sandbox, not to UPI. An agent can hand a shop the right to take one payment, without showing it the agent's own token. The switch checks every rule when the shop uses it.

| Call                          | Who      | Body                                                             |
| ----------------------------- | -------- | ---------------------------------------------------------------- |
| `POST /payment-tokens`        | agent    | `source_id` (a block or delegation), `payee_vpa`, `amount_paise` |
| `POST /payment-tokens/redeem` | merchant | `token`, `amount_paise`, `client_ref?`, `note?`                  |

A token works once, for exactly that amount, and for 15 minutes. If a delegation needs the user to act first, using the token asks them, and the payment waits.

## AutoPay

| Call                                             | Token    | Body                                                                                                       |
| ------------------------------------------------ | -------- | ---------------------------------------------------------------------------------------------------------- |
| `POST /autopay/mandates`                         | user     | `merchant_vpa`, `max_amount_paise`, `amount_paise?`, `frequency`, `start_date`, `end_date`, `pin`, `note?` |
| `POST /autopay/mandates/{id}/pause`              | user     | `pin`. Also `/resume` and `/revoke`.                                                                       |
| `POST /autopay/mandates/{id}/next-amount`        | merchant | `amount_paise`, until the notice for the next debit goes out                                               |
| `POST /autopay/debits/{id}/approve`              | user     | `pin`, for debits over the limit                                                                           |
| `GET /autopay/mandates`, `/{id}`, `/{id}/debits` | any      |                                                                                                            |

## Events and webhooks

- `GET /events/stream` sends events as they happen (server-sent events). Send `Last-Event-ID` or `?after=` to continue where you left off. With a bank app token, only that user's events arrive.
- `GET /events?after=&limit=` reads the same history.
- Merchants with a webhook URL get a signed POST for each change. `AgentPe-Signature: t=<time>,v1=<signature>` is the hex HMAC-SHA256 of `<time>.<body>` with the merchant's webhook secret. A notice can arrive more than once, so use its `id` to spot repeats.

## Ledger and rules

`GET /ledger/journals`, `GET /ledger/verify` and `GET /rules`.

## Sandbox controls

All need the admin token, except the reads.

| Call                                    | Body                                                                                                  |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `GET /sim/clock`                        |                                                                                                       |
| `POST /sim/clock/advance`               | `seconds` or `to`. Whatever falls due on the way happens in order.                                    |
| `POST /sim/clock/freeze`                | `frozen`                                                                                              |
| `GET`, `PUT /sim/flags`                 | `hold_settlement`, `approval_ttl_minutes`, `explicit_user_action`                                     |
| `GET /sim/banks`, `PUT /sim/banks/{id}` | `up`                                                                                                  |
| `POST /sim/transactions/{id}/settle`    | `outcome` (`success` or `reverse`), for a payment that was left pending                               |
| `GET`, `POST /sim/users`                | `handle`, `name`, `mobile`, `pin`, `balance_paise`, `closed_user_group?`                              |
| `GET`, `POST /sim/merchants`            | `handle`, `name`, `category?`, `webhook_url?`, `refund_policy?`. The answer has the keys, shown once. |
| `PUT /sim/merchants/{id}/webhook`       | `url`                                                                                                 |
| `POST /sim/reset`                       | Deletes everything and starts again from the seed data.                                               |
