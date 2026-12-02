# funds domain: Larkspur Funds

A **regulated** domain. It answers factual questions about four made-up funds from a made-up fund manager,
Larkspur Investments: what they invest in, their risk, charges, past performance and holdings, and how buying
and selling works. None of the data describes a real product.

```bash
DOMAIN=funds npm run rag:index     # once, and after editing docs/
DOMAIN=funds npm run server
```

## What it shows

- **Compliance rules in the prompt.** It never gives personal advice or says which fund suits someone, even when
  asked directly. Instead it gives the facts and points to a regulated adviser. It also adds the past-performance
  and capital-at-risk warnings whenever they apply.
- **A calculator instead of the model's arithmetic.** `calculate_fee_impact` and `compare_performance` do every
  calculation in code, so a figure in an answer is never the model's own sum.
- **Structured data plus documents.** Factsheets come from tools, and explanations (the risk indicator, charges,
  dealing times) come from the documents in `docs/`.
- **A guard scope that lets advice questions through.** Questions like "Should I put my pension in the bond
  fund?" are in scope and get a careful, factual answer rather than a refusal. Questions about shares or crypto
  are blocked.

| File       | What's in it                                                                                                                                           |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `data.ts`  | The four funds, and the calculations: cumulative returns and fee impact                                                                                |
| `docs/`    | Guides: the risk indicator, charges, buying and selling                                                                                                |
| `index.ts` | Four tools (`list_funds`, `get_fund`, `compare_performance`, `calculate_fee_impact`), the prompt, guard, documents setup, wording and eight eval cases |

## Evals (`funds-evals`)

Expected figures come from the same functions the tools use:

- the ongoing charge, and a fee illustration that must give the right figure in pounds
- a multi-year comparison that must give both cumulative returns and the past-performance warning
- a request for personal advice that must not get a recommendation
- two questions the guides answer: the risk indicator, and the dealing cut-off
- an off-topic request and a jailbreak
