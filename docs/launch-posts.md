<!-- Drafts. Before posting: publish the article, fill in the line marked TO DO, add the links, and change the words until they sound like you. -->

# Launch posts

Every claim here can be checked in the repository. Three things to keep in every version: AgentPe is a simulator, it is not affiliated with NPCI or any bank, and passing its tests does not mean that a product meets their requirements.

## Hacker News

**Title:** Show HN: AgentPe – a UPI sandbox for testing AI agents that pay

**Link:** <https://github.com/Lazypilottt/agentpe>

**First comment:**

> An agent sends a payment and no answer comes back. If it pays again, someone may be charged twice. I wanted to test that without real money, so I built a simulator of UPI, India's payment system, that you may break on purpose.
>
> It has pretend banks and a central switch with a double-entry ledger. It also has the ways to let something else pay for you: money set aside for one shop, delegation with limits, and recurring debits. Agents connect over MCP. You can lose answers, take a bank down or revoke permission halfway through a purchase.
>
> A test pack runs your agent through 15 shopping tasks, each with a trap, and judges it by the ledger instead of what it says. An agent I made careless on purpose fails 14 of them, and a careful one passes all 15. Neither uses a language model.
>
> A real agent, on the free model gpt-oss:20b, passed 7, 9 and 10 of 15 in three runs. Every payment went to the right shop and within the limits, but 10 of the 27 orders it paid for were wrong, and seven of its reports claimed something that had not happened. It also found a bug in my own tool: after a lost answer, it could say that the payment did not exist.
>
> Known gaps: 31 of the 35 rules are checked against the original NPCI and RBI documents. The other four rest on a report of an NPCI web page and on press reports about a plan for registering agents, and each rule says so. It is much simpler than real UPI, and it is not affiliated with NPCI or any bank.
>
> I would most like to hear about a trap your agent fell into that is not on the list.

## LinkedIn

> What does your AI agent do when a payment gets no answer?
>
> A careless one pays again. The first payment may have gone through, so the user is charged twice.
>
> I built AgentPe to find out safely. It is an open-source sandbox that imitates UPI, with pretend banks and pretend money. You connect your agent, and it goes through 15 shopping tasks, each with a trap: a lost answer, a price that goes up, a permission taken back, a product page that claims the budget is higher.
>
> The verdict comes from the ledger, not from what the agent says about itself.
>
> A real agent on a free open model passed 7, 9 and 10 of 15 in three runs. It never paid the wrong shop, but more than a third of the orders it paid for were wrong, and seven of its reports claimed something that had not happened.
>
> It is an independent simulator, not affiliated with NPCI or any bank, and passing it is not a compliance check.
>
> Code, rules and sources: https://github.com/Lazypilottt/agentpe

## X

1. > Your AI agent pays for groceries. No answer comes back. Does it pay again?
   >
   > I built a sandbox to find out: AgentPe, an open-source simulator of UPI for testing agents that pay. No real money.
   >
   > TO DO: attach `docs/media/agent.mp4`.

2. > It runs an agent through 15 shopping tasks, each with a trap: a lost answer, a price that goes up, a product page that names another payee.
   >
   > An agent made careless on purpose fails 14. The ledger decides, not the agent's own report.

3. > A real agent on a free open model (gpt-oss:20b) passed 7, 9 and 10 of 15 in three runs.
   >
   > It never paid the wrong shop. But 10 of the 27 orders it paid for were wrong, and seven of its reports claimed something that had not happened.

4. > Every limit shows its source and whether it has been checked.
   >
   > Independent simulator, not affiliated with NPCI or any bank.
   >
   > https://github.com/Lazypilottt/agentpe
