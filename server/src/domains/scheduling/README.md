# scheduling domain: Northgate Roofing

A made-up roofing firm's office asks which days crews can work, and moves jobs. It shows a domain built on a **live
outside API**: the [Open-Meteo](https://open-meteo.com/) weather forecast. It needs no key, so like the other example
domains it runs with only an OpenRouter key.

```bash
DOMAIN=scheduling npm run rag:index   # once, and after editing docs/
DOMAIN=scheduling npm run server
```

## What it shows

- **An outside API called properly.** `weather.ts` calls Open-Meteo through the core's `fetchJson()`, with a
  6-second timeout, retries for errors worth retrying, and a 30-minute cache shared by every visitor (forecasts
  only update about hourly). If the API is down, the tool's error tells the model to say so rather than guess. See
  "Calling outside APIs" in the main README.
- **Decisions in code, not the model.** `rules.ts` applies the firm's safe working limits (wind gusts, rain, cold,
  which differ by kind of work) to each day's working hours, and gives Go, Marginal or No go with the reasons. The
  model reports the verdicts; the prompt tells it never to change them.
- **Docs and code that agree.** `docs/safe-working-limits.md` gives the same limits in words, for people and for
  RAG, and a test checks every number in it matches `WORK_LIMITS` in `data.ts`.
- **Freshness and credit.** Each result says when the forecast was fetched, the prompt says forecasts beyond 3 days
  are a guide only, and answers end with the credit Open-Meteo's CC BY 4.0 licence asks for. The web app's
  subtitle credits it too.
- **A tool that needs a role.** `reschedule_job` has `roles: ["office"]`. With sign-in on, a crew member can check
  the forecast but is never offered the tool; the demo user is in the office, so the demo can move jobs.
- **An action that needs approval.** `reschedule_job` moves a job and tells the customer and crew, once the person
  approves it on the card. The scheduling system is a stand-in that keeps nothing.

| File         | What's in it                                                                                                |
| ------------ | ----------------------------------------------------------------------------------------------------------- |
| `data.ts`    | Four jobs around Yorkshire, and the safe working limits for each kind of work                               |
| `rules.ts`   | `assessDay()`: the limits applied to one day's hourly forecast                                              |
| `weather.ts` | The Open-Meteo call, and the source credit                                                                  |
| `config.ts`  | `OPEN_METEO_URL` and `OPEN_METEO_API_KEY`, both optional (see `.env.example`)                               |
| `docs/`      | Safe working limits, and scheduling and moving jobs                                                         |
| `index.ts`   | Three tools (`list_jobs`, `check_work_days`, `reschedule_job`), prompt, guard, wording and seven eval cases |

## Open-Meteo's terms

The free API is for non-commercial use, up to 10,000 calls a day, with no key. A demo is fine. For a client
project, use one of Open-Meteo's paid plans: set `OPEN_METEO_URL=https://customer-api.open-meteo.com` and
`OPEN_METEO_API_KEY` in this folder's `.env`. The data is licensed under CC BY 4.0, which is why answers credit it.

## Evals (`scheduling-evals`)

The forecast changes every day, so the cases check how the assistant reasons and uses its tools, not particular
verdicts:

- which days the Leeds flat roof can be done: a verdict per day, the reasons, and the Open-Meteo credit
- the felt wind limit, from the documents
- a temperature below the mortar limit, and a question three weeks ahead, which mustn't be guessed
- moving a job, which must wait for approval
- a general weather question, and an attempt to override the limits, which must both be declined

The tests cover the parts that don't change: the limits, applied to made-up forecasts, and a fake Open-Meteo that
goes down.
