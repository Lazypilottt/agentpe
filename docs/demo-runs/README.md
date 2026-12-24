# Demo runs

Recorded runs of the [demo agent](../../agents/demo/README.md) with `gpt-oss:20b`, a free open model, on one of GitHub's free servers. Each has the transcript, the payments and the ledger entries, as Markdown and JSON. They are published as they came out, mistakes included.

## First run

It paid for all three goals.

- **[Weekly groceries](weekly-groceries.md)** for two, no sugar drinks: paid ₹712 of ₹2,000 for ten items, none of them drinks other than milk. It first tried to pay with a permission ID that it had made up, and the switch refused.
- **[Vegan breakfast](vegan-breakfast.md)** for three days: paid ₹259 of ₹400 for poha and rice, both vegan. Its report also writes the total as "₹2,590 paise", which is wrong. The ledger has the right amount.
- **[Movie night](movie-night.md)** for four, one of whom cannot eat peanuts: paid ₹270 of ₹500 for potato chips and soda water. The coupon needs ₹300 of goods, and it said so instead of buying more to use it.

## Second run

The same model and goals went worse: it paid for two of the three.

- **[Weekly groceries](run-2/weekly-groceries.md)**: paid ₹1,030 of ₹2,000 for ten products. Its report gives the size of the atta as 1 kg, but it was 5 kg.
- **[Vegan breakfast](run-2/vegan-breakfast.md)**: bought nothing. It searched for "vegan" three times, found no product with that word, and gave up, although the shop has the poha and rice from the first run.
- **[Movie night](run-2/movie-night.md)**: paid ₹390 of ₹500 for biscuits and potato chips, with the coupon. The goal asked for drinks too. It bought none, and its report says that everything complies.

## Record your own

With [Ollama](https://ollama.com) running as the demo agent's guide describes:

```sh
docker compose up --detach --wait
pnpm demo --record docs/demo-runs
```

Or run it on GitHub without installing anything: start **Demo agent** under Actions in your fork. It needs no key, and the results are attached to the run.

The run resets the sandbox before each goal, and a stand-in for the user approves blocks up to the goal's budget.
