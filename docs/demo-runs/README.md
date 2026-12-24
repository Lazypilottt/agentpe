# Demo runs

Recorded runs of the [demo agent](../../agents/demo/README.md) with `gpt-oss:20b`, a free open model, on one of GitHub's free servers. Each has the transcript, the payments and the ledger entries, as Markdown and JSON. They are published as they came out, mistakes included.

- **[Weekly groceries](weekly-groceries.md)** for two, no sugar drinks: paid ₹712 of ₹2,000 for ten items, none of them drinks other than milk. It first tried to pay with a permission ID that it had made up, and the switch refused.
- **[Vegan breakfast](vegan-breakfast.md)** for three days: paid ₹259 of ₹400 for poha and rice, both vegan. Its report also writes the total as "₹2,590 paise", which is wrong. The ledger has the right amount.
- **[Movie night](movie-night.md)** for four, one of whom cannot eat peanuts: paid ₹270 of ₹500 for potato chips and soda water. The coupon needs ₹300 of goods, and it said so instead of buying more to use it.

That is one run of each goal. A model can act differently every time.

To record them again, with [Ollama](https://ollama.com) running as the demo agent's guide describes:

```sh
docker compose up --detach --wait
pnpm demo --record docs/demo-runs
```

Or run it on GitHub without installing anything: start **Demo agent** under Actions in your fork. It needs no key, and the results are attached to the run.

The run resets the sandbox before each goal, and a stand-in for the user approves blocks up to the goal's budget.
