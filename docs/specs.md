# Agent protocol versions

What each bridge follows, and where it differs. Real UPI rules and their sources are in [`rules/`](../rules).

| Protocol                                                                                | Version                                                     | Where it is used                                        |
| --------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------- |
| [Universal Commerce Protocol (UCP)](https://github.com/Universal-Commerce-Protocol/ucp) | `2026-08-25` (tag `v2026-08-25`)                            | [`bridges/ucp`](../bridges/ucp), served by the store    |
| [Agent Payments Protocol (AP2)](https://github.com/google-agentic-commerce/AP2)         | `v0.2.0`                                                    | [`bridges/ap2`](../bridges/ap2)                         |
| [Model Context Protocol (MCP)](https://modelcontextprotocol.io)                         | as in `@modelcontextprotocol/sdk` 1.32                      | [`bridges/mcp`](../bridges/mcp), the store's `/api/mcp` |
| [WebMCP](https://github.com/webmachinelearning/webmcp)                                  | `document.modelContext`, as in `@w3c/webmcp-polyfill` 0.2.2 | the store's page                                        |

## UCP

The store offers the shopping service over REST with the checkout capability and the AP2 mandates extension. It does not offer carts, catalogue, orders, discounts, fulfilment or identity linking.

- Every answer is checked against UCP's released JSON Schemas in the tests.
- Request signatures (RFC 9421) are not checked. Whoever has a checkout's ID can use it.
- Locally the profile is served over HTTP. UCP requires HTTPS, so a hosted store must have it.
- There is no step for choosing a delivery slot. The shop takes the first free one and says so in `messages`.
- `merchant` is added to each checkout, because AP2 limits by shop are checked against it.
- UCP names a payment handler after its maker's domain. Ours is `example.agentpe.upi`. The domain `agentpe.example` is reserved and has no pages, so its `spec` and `schema` links do not open.

## AP2

- What earlier AP2 called an intent mandate is now an **open** mandate, and a cart mandate is a **closed** one. There is one pair for the checkout and one for the payment.
- Mandates are read in both directions with the official Python SDK: the tests hold a mandate it wrote.
- Only a direct chain is accepted: the user signs for one agent, and that agent signs the closed mandate. Chains of several agents, `x5c` certificates and mandates bound by `issuer_jwt_hash` are refused.
- `payment.allowed_pisps` is refused as an unknown limit. A limit that is not understood is never skipped.
- An empty `acceptable_items` list is refused. The Python SDK reads it as "anything". An agent can leave out parts of an SD-JWT, so that reading would let it widen what the user asked for.
- AP2 does not say what a UCP checkout uses as audience and nonce. Here the audience is the shop's payment address and the nonce is the checkout's ID.
- UCP's schema pattern for `ap2.checkout_mandate` has no room for a chain (`~~`), although its text allows one. The chain is accepted.
