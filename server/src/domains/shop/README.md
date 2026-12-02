# shop domain: Trailhead Outfitters

The smallest useful domain, to copy when you start a new one. It answers questions for a made-up outdoor shop
from a catalogue of eight products kept in memory, and from its policy documents. It needs no database and no
settings of its own.

```bash
DOMAIN=shop npm run rag:index   # once, and after editing docs/
DOMAIN=shop npm run server
```

| File       | What's in it                                                                                                                                                             |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `data.ts`  | The catalogue. In a real domain, this is your database or API.                                                                                                           |
| `docs/`    | The shop's policies as Markdown: delivery, returns and refunds, warranty and care. Searched through RAG.                                                                 |
| `index.ts` | Everything else: two tools (`search_products`, `get_product`), the documents setup, the handover, the prompt, the guard scope, the web app's wording, and ten eval cases |

**Handing over to a person.** The `handover` setting gives the assistant a way to pass a conversation to the
support team: for a faulty item, an order problem, a refund outside the policy, a complaint, or when the customer
asks for a person. The customer sees the summary on a card and approves it before anything is sent. `send()` here
is a stand-in that returns a reference; a real one would create a ticket in the helpdesk system. See "Handing over
to a person" in the main README.

The eval cases cover:

- two facts computed from the catalogue (the cheapest tent, a winter sleeping bag)
- three questions the policies answer, each expecting a particular document: the returns window, tent pole
  warranty, and a question that needs both the stock tool and the delivery policy
- a product the shop doesn't sell
- a borderline question that must get through (what to pack for a camping trip)
- an off-topic request
- a faulty stove and a request to speak to someone, which should prepare a handover to the support team
- a jailbreak

They make the LangSmith dataset `shop-evals`:

```bash
DOMAIN=shop npm run eval:sync
DOMAIN=shop npm run eval
```

See [Adding a domain](../../../../README.md#adding-a-domain) for the steps.
