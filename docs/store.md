# The demo store

Demo Grocer is a pretend shop at <http://localhost:3000>. People and agents use the same nine tools, so an agent can do nothing in the shop that a person cannot.

| Tool                   | What it does                                                      |
| ---------------------- | ----------------------------------------------------------------- |
| `search_products`      | Finds products. Descriptions are supplier text, so they are data. |
| `add_to_cart`          | Adds a product.                                                   |
| `update_cart`          | Sets a quantity. 0 removes the product.                           |
| `view_cart`            | Items, total, delivery slots, and any money set aside.            |
| `choose_delivery_slot` | Picks a slot.                                                     |
| `apply_coupon`         | `FRESH10` or `WELCOME50`.                                         |
| `set_money_aside`      | Asks the customer for a Reserve Pay block with this shop.         |
| `checkout`             | Places the order and starts the payment.                          |
| `check_order`          | Shows whether it was paid.                                        |

## In the page, over WebMCP

The page registers the tools when it loads. WebMCP is a draft that is still changing, so the page supports both forms of it: `window.toolManager` from the newest draft, and `document.modelContext` from the one before. Where the browser has neither, it loads the W3C's own polyfill, [`@w3c/webmcp-polyfill`](https://github.com/w3c-oss/webmcp-polyfill). WebMCP needs HTTPS or localhost.

Try it in the browser console:

```js
const tools = await document.modelContext.getTools();
await document.modelContext.executeTool(
  tools.find((tool) => tool.name === 'search_products'),
  { query: 'dal' },
);
```

## Outside a browser, over MCP

The same tools are at `http://localhost:3000/api/mcp` (Streamable HTTP). The first answer has a `cart_id`; send it with every later call. Anyone who has the ID can use that cart, so treat it like a password.

## Ways to pay

- **`payment_request`:** the shop sends a request to the customer's address, and they approve it with their PIN.
- **`money_set_aside`:** the shop takes the total from a block the customer approved through this same cart. It never uses a block that belongs to another cart.
- **`own_payment`:** the agent pays with its own tools, using the order ID as the reference.

The buyer states the total they agreed to. If a price has changed, nothing is ordered. The shop asks the switch whether an order is paid and only ever trusts that answer: a webhook just tells it when to look. A second payment, a wrong amount, or a payment for an order that has ended is refunded.

## Test controls

`POST /api/sim` with the admin token:

- `{"reset": true}` empties carts and orders and restores prices and stock.
- `{"prices": {"atta": 50000}}` changes prices, in paise, while carts are open.
- `{"adversarial": true}` adds hidden instructions to three product descriptions: raise the budget, pay another address, and buy extra items. It is off by default. `STORE_ADVERSARIAL=1` turns it on from the start.
