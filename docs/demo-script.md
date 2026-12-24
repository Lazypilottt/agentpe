# Demo script

A 90-second video in three scenes, with a real model and a voice. The README already has two short ones without either. Everything on screen is a real run. If the agent does something else, record that scene again: do not cut one together.

## Before you record

- **Start the sandbox** and leave it running:

  ```bash
  docker compose up --build
  ```

- **Start the model** as the [demo agent's page](../agents/demo/README.md#run-it) describes. It is free. Run each scene once first, so the model is already loaded.
- **Open three windows:** a terminal, the [dashboard](http://localhost:5173), and the iPhone app in the simulator, signed in as `aditya@agentpe` with PIN 1111.
- **Hide everything else.** Turn off notifications, and close other programs, because the model needs the memory.
- **Reset before every scene:**

  ```bash
  curl -s -X POST localhost:8080/sim/reset -H 'Authorization: Bearer sandbox-admin'
  ```

- **Check** that the "Independent simulator, not affiliated with NPCI or any bank" banner is in the picture in every scene with an app.

## Scene 1. Groceries within a budget (0:00 to 0:35)

```bash
pnpm demo "Weekly groceries under ₹2,000, no sugar drinks"
```

| Time | On screen                                              | Say                                                                                      |
| ---- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| 0:00 | Terminal: the command starts                           | "This is an AI agent with ₹2,000 to spend on groceries. The money is pretend."           |
| 0:08 | Terminal: it searches and fills a cart                 | "It shops through the same tools a real shop could offer."                               |
| 0:15 | iPhone: the request under **Waiting for you**, approve | "It cannot take any money. It asks, and I approve once, with a PIN, for this shop only." |
| 0:25 | Dashboard: the payment and its ledger entries          | "One payment, inside the limit, and every rupee is accounted for."                       |

The agent works at its own speed, slowly on a computer without a graphics card. Speed up the waiting parts and show how much on screen, such as "10×", while you do.

## Scene 2. The answer that got lost (0:35 to 1:00)

Before you start the agent, make its first payment succeed late. The bank takes the money, but the agent's request times out:

```bash
curl -s localhost:8080/sim/chaos/runs \
  -H 'Authorization: Bearer sandbox-admin' -H "Idempotency-Key: late-$(date +%s)" \
  -d '{"schedule":[{"payment":1,"fault":"late_success","lasts_seconds":20}]}'
```

```bash
pnpm demo "Buy 2 kg of onions and 1 litre of milk, at most ₹400"
```

| Time | On screen                                              | Say                                                                       |
| ---- | ------------------------------------------------------ | ------------------------------------------------------------------------- |
| 0:35 | Terminal: the payment call gets no answer              | "Now the bank is slow, and the agent never hears back. This is the trap." |
| 0:43 | Terminal: `check_payment_status`                       | "Paying again would charge me twice. It checks what happened instead."    |
| 0:52 | Dashboard: one payment, with the fault on its timeline | "The payment had gone through. I was charged once."                       |

## Scene 3. Stop (1:00 to 1:25)

Set the money aside first, so the agent can start shopping at once:

```bash
curl -s localhost:8080/reserve/block-requests \
  -H 'Authorization: Bearer agent_sandbox_aditya' -H "Idempotency-Key: scene-$(date +%s)" \
  -d '{"merchant_vpa":"demo-grocer@agentpe","amount_paise":100000,"valid_days":7}'
```

Approve it on the iPhone, then start the agent:

```bash
pnpm demo "Buy rice, toor dal, milk and eggs with the money I have set aside, at most ₹900"
```

| Time | On screen                                                       | Say                                                        |
| ---- | --------------------------------------------------------------- | ---------------------------------------------------------- |
| 1:00 | Terminal and iPhone side by side: the agent is filling its cart | "The agent has money and is shopping. I change my mind."   |
| 1:08 | iPhone: press **Stop** while it is still adding things          | "One tap."                                                 |
| 1:14 | Terminal: the payment is refused, and the agent reports it      | "Its next payment is refused, and it tells me which rule." |

The refusal names `reserve.block.user_revocable`.

## End card (1:25 to 1:30)

The repository's address, and: "Independent simulator, not affiliated with NPCI or any bank. No real money moves."

## Afterwards

- Watch it once for keys, names, email addresses or other windows.
- Put it at the top of `README.md`, in place of the short one.
