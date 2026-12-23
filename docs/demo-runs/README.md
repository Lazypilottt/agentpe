# Demo runs

Recorded runs of the [demo agent](../../agents/demo/README.md): the transcript, the payments and the ledger entries, as Markdown and JSON.

No runs are recorded yet, because they need a Claude API key. To record all three goals:

```sh
docker compose up --detach --wait
pnpm demo --record docs/demo-runs
```

Or run it on GitHub without installing anything: add the key as a repository secret called `ANTHROPIC_API_KEY`, then start **Demo agent** under Actions. The results are attached to the run.

The run resets the sandbox before each goal, and a stand-in for the user approves blocks up to the goal's budget.
