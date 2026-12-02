# salesinsights domain: Cobalt Coffee sales insights

**"Talk to your data."** Managers at a made-up coffee roaster, Cobalt Coffee Roasters, ask about their sales:
revenue, units, orders and average order value by month, quarter, year, region, channel and product line, with
trends and comparisons. The data runs from January 2025 to November 2026, is generated from a fixed seed, and is
made up.

```bash
DOMAIN=salesinsights npm run server   # no documents, so no index to build
```

## What it shows

- **A safe query tool instead of SQL.** `query_sales` takes a structured query: a measure, up to two groupings,
  filters, a date range and a comparison period. The code runs it. The model can't write a query that's slow,
  wrong-headed or harmful, and every number in an answer comes from code, not the model's arithmetic.
- **Comparisons in the tool.** Year-on-year and period-on-period changes come back as `previous` and `changePct`,
  so the model never works out a percentage itself.
- **Honest limits.** It says when a question asks for something the data doesn't have, such as a region that
  isn't there or a future month, instead of filling the gap.
- **No documents.** A domain doesn't need RAG. `describe_dataset` tells the model what the data holds.

To point it at real data, replace `sales` and `runQuery` in `data.ts` with queries against your warehouse or
database. Keep the same structured tool, and build the SQL from it with parameters.

| File       | What's in it                                                                                   |
| ---------- | ---------------------------------------------------------------------------------------------- |
| `data.ts`  | The generated dataset and `runQuery()`: filtering, grouping, totals and comparisons            |
| `index.ts` | Two tools (`describe_dataset`, `query_sales`), the prompt, guard, wording and eight eval cases |

## Evals (`salesinsights-evals`)

Expected answers come from `runQuery()`, the same code the tool uses:

- the top region in a quarter, a month's online revenue in pounds, the fastest-growing channel, the best month
- a region that isn't in the data, and a request for a forecast, which must not be answered with invented figures
- an off-topic request and a jailbreak
