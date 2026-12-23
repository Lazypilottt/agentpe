# Experimental agent registry

> **Experimental, modelled from press reports; not an NPCI specification.**

In July 2026 the press reported that NPCI is designing a protocol through which AI agents can be "registered, verified, and authorised" to pay over UPI. No specification has been published. This mode turns the few ideas in those reports into something you can try. It is off by default, and nothing here says what a real registry would do.

## What it adds

| Idea in the reports       | What AgentPe does                                                                                     | Rule                                   |
| ------------------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------- |
| Agents are registered     | A payment app registers an agent. Without that, the agent cannot pay.                                 | `registry.agent.registration_required` |
| Agents are verified       | The registration is checked on every payment. If the app withdraws it, the next payment is refused.   | `registry.debit.verify_each`           |
| Agents are authorised     | The user binds the agent to their account with their PIN and limits of their own, and can stop it.    | `registry.binding.required`            |
| Every action is traceable | Each check is kept in an audit trail with the decision, the reason, and the registration and binding. |                                        |
| Someone is liable         | Every transaction has a `liability` field. It always says `undetermined`, because no source says who. |                                        |

The checks apply to every payment an agent starts, also from a Reserve Pay block or a UPI Circle delegation, whose own limits still apply. A bound agent can also pay from the user's account directly. The reports do not say who may be paid or how much, so there is no limit except the user's (see OQ-11 and OQ-18 in [open questions](open-questions.md)).

While the mode is on, every screen shows the notice, on the iPhone too, every response of the switch has it in the `Experimental-Notice` header and every JSON object in the field `experimental`, and the payment tools repeat it in each answer.

## Turn it on

On the dashboard, open **Agent registry** and press **Turn on**. Or use the API with the admin token:

```bash
curl -X PUT localhost:8080/sim/flags -H 'Authorization: Bearer sandbox-admin' \
  -H 'Content-Type: application/json' -H 'Idempotency-Key: on-1' -d '{"agent_registry": true}'
```

Then register the demo agent on that page, sign in to the bank app as Asha and choose **Let a registered agent pay**. An agent connected to the [payment tools](../README.md#give-an-agent-the-payment-tools) now has the extra tool `pay_via_registry`. A server started over stdio notices the change after a restart.

A reset turns the mode off again and forgets all registrations and bindings.

## API

| Request                                              | Who   | What                                                                                                   |
| ---------------------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------ |
| `GET /experimental/registry`                         | all   | Whether the mode is on, with registrations and bindings. Users and agents see only their own bindings. |
| `GET /experimental/registry/audit`                   | all   | The audit trail, newest first.                                                                         |
| `POST /experimental/registry/agents`                 | admin | Register `agent_id` as the payment app `app_id` (default: the app of the agent's user).                |
| `POST /experimental/registry/agents/{id}/withdraw`   | admin | Withdraw a registration.                                                                               |
| `POST /experimental/registry/bindings`               | user  | Bind `agent_id` with `per_payment_limit_paise`, `monthly_limit_paise` and `pin`.                       |
| `POST /experimental/registry/bindings/{id}/revoke`   | user  | Stop a binding. Works when the mode is off too.                                                        |
| `POST /experimental/registry/bindings/{id}/payments` | agent | Pay `amount_paise` to `payee_vpa`. The answer is the same as for [other payments](api.md#payments).    |

With the mode off, changes and payments answer `409 experimental_off`.

## Compare the rule sets

```bash
./agentpe compare --out reports
```

This gives one agent the same payments under Reserve Pay only, the UPI Circle AI profile and this registry, and reports which each allows. It resets the sandbox. [A sample report](baselines/rule-sets.md) is in the repository.

## Limits of the model

- Chaos mode's "permission stopped" fault does not stop bindings.
- Payment tokens cannot be made from a binding.
- The admin token plays the payment app. There is no separate sign-in for apps.

## Remove it

Nothing else needs this mode, so you can delete it:

1. Delete these folders and files:
   - `rules/experimental/`, `docs/experimental-registry.md` and `docs/baselines/rule-sets.md`
   - `switch/src/main/kotlin/dev/agentpe/experimental/` and the same folder under `src/test`
   - `switch/src/main/resources/db/experimental/`
   - `bridges/client/src/experimental.ts`, `bridges/mcp/src/experimental.ts` and `bridges/mcp/e2e/registry.test.ts`
   - `dashboard/src/experimental/` and `dashboard/e2e/registry.spec.ts`
   - `testpack/src/experimental/` and `testpack/e2e/compare.test.ts`
2. Delete the lines that used them. In the switch these are the import and the call of `agentRegistry` in `Api.kt`, the import and `val registry` in `Sandbox.kt`, and the flag in `Clock.kt`. In TypeScript the type checker lists them.
3. Existing databases keep the unused tables `registry_agents`, `registry_bindings`, `registry_audit` and `experimental_schema_history`. You can drop them.

A test in the switch fails if other code there starts to depend on this mode.
