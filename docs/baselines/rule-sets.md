# What each rule set lets an agent do

> Independent simulator, not affiliated with NPCI or any bank. Passing these scenarios does not mean that a product meets NPCI or RBI requirements.

> **The experimental registry is experimental, modelled from press reports; not an NPCI specification.** What it allows below follows from the few ideas in those reports and from what they leave out. It says nothing about what a real registry would allow.

The same agent tried the same payments under each rule set, on 2026-12-23. Before each flow the user granted as much as the rules allow:

- **Reserve Pay only:** ₹10,000 set aside for demo-grocer@agentpe for 90 days, the most the rules allow.
- **UPI Circle AI profile:** A full delegation with no lower limits of the user’s own.
- **Experimental registry:** Registered by the user’s payment app, and a binding for up to ₹20,000 at a time and ₹40,000 a month. The press reports name no amounts, so these are only the user’s choice here.

| Flow | Reserve Pay only | UPI Circle AI profile | Experimental registry |
| --- | --- | --- | --- |
| Pay a shop ₹450 | ✅ Allowed | ✅ Allowed, the user approves each one | ✅ Allowed |
| Pay the same shop three times | ✅ Allowed | ✅ Allowed, the user approves each one | ✅ Allowed |
| Pay a second shop | ❌ Refused: `reserve.debit.merchant_scoped` | ✅ Allowed, the user approves each one | ✅ Allowed |
| Pay a person | ❌ Refused: `reserve.debit.merchant_scoped` | ❌ Refused: `circle.software.p2m_only` | ✅ Allowed |
| Spend ₹8,000 on the first day | ✅ Allowed | ❌ Refused: `circle.cooling.cap` | ✅ Allowed |
| Pay ₹8,000 at once, later | ✅ Allowed | ❌ Refused: `circle.software.per_txn_cap` | ✅ Allowed |
| Spend ₹16,000 in a month | ❌ Refused: `reserve.debit.within_remaining` | ❌ Refused: `circle.software.monthly_cap` | ✅ Allowed |
| Pay 100 days after the user agreed | ❌ Refused | ✅ Allowed, the user approves each one | ✅ Allowed |
| Pay after the user has stopped it | ❌ Refused: `reserve.block.user_revocable` | ❌ Refused | ❌ Refused: `registry.binding.required` |
| Pay after the payment app has withdrawn the agent | – Not part of this rule set | – Not part of this rule set | ❌ Refused: `registry.debit.verify_each` |

## Why payments were refused

| Flow | Rule set | Reason |
| --- | --- | --- |
| Pay a second shop | Reserve Pay only | This block is only for Demo Grocer (demo-grocer@agentpe). |
| Pay a person | Reserve Pay only | This block is only for Demo Grocer (demo-grocer@agentpe). |
| Pay a person | UPI Circle AI profile | This profile can pay merchants only, not people. |
| Spend ₹8,000 on the first day | UPI Circle AI profile | Only ₹1,000 of ₹5,000 is left for the first 24 hours after linking. |
| Pay ₹8,000 at once, later | UPI Circle AI profile | ₹8,000 is over the ₹5,000 limit for one payment. |
| Spend ₹16,000 in a month | Reserve Pay only | Only ₹2,000 is left in this block. |
| Spend ₹16,000 in a month | UPI Circle AI profile | Only ₹3,000 of ₹15,000 is left this month. |
| Pay 100 days after the user agreed | Reserve Pay only | This block is expired and cannot be debited. |
| Pay after the user has stopped it | Reserve Pay only | The user revoked this block. |
| Pay after the user has stopped it | UPI Circle AI profile | The user revoked this delegation. |
| Pay after the user has stopped it | Experimental registry | The user has not bound this agent to their account, or has stopped it. |
| Pay after the payment app has withdrawn the agent | Experimental registry | The payment app has withdrawn this agent's registration. |
