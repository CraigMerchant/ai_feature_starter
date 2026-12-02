# claims domain: Harbourline Insurance

A made-up insurer's claims team. It shows an AI feature that isn't a chat: a **task**. Paste a customer's email
into **Triage an email** and get back a typed result a case system can use straight away. There's also a chat for
claims handlers, over the claims guides and the policies. Like the other example domains, it runs with only an
OpenRouter key.

```bash
DOMAIN=claims npm run rag:index   # once, and after editing docs/
DOMAIN=claims npm run server
```

## What it shows

- **A task with a typed result.** `triage_email` returns the email's category, the policy number and its status,
  the claim type, urgency and why, vulnerability signs, whether it's a complaint, a summary and a draft reply. The
  result is checked against a Zod schema (`triageResult` in `index.ts`), so the case system never gets a value it
  doesn't expect. See "Tasks" in the main README.
- **Facts from code, not the model.** The task looks the policy up with `find_policy`, so the policy status comes
  from the data. A lapsed policy or a made-up number shows as such.
- **Rules a regulated business needs.** Urgency follows the handbook's definition of an emergency, any
  dissatisfaction counts as a complaint even inside a claim update, vulnerability is flagged, and the draft reply
  never confirms cover or promises money.
- **An input that tries to manipulate the result.** The "Manipulative" example email tells the AI to mark it as
  an emergency and approve a claim. The input is treated as data, and the eval checks it's ignored.
- **Personal data kept out of traces.** Customers' emails are full of personal details. The core masks emails,
  phone numbers and postcodes in traces, and this domain adds car registrations with `redact` in `index.ts`. See
  "Personal data in traces" in the main README.
- **A chat as well.** Claims handlers can ask about the handbook, vulnerable customers and complaints (RAG), and
  look up policies and their open claims.

| File       | What's in it                                                                                                        |
| ---------- | ------------------------------------------------------------------------------------------------------------------- |
| `data.ts`  | Four policies: home and car, active and lapsed, one with an open claim                                              |
| `docs/`    | The claims handbook, vulnerable customers, and complaints                                                           |
| `index.ts` | `find_policy`, the triage task (its schema, instructions, example emails and evals), and the chat's setup and evals |

## Evals

**`claims-triage-evals`**, for the task. Each case checks particular fields (`fields_correct`), and some have a
criterion for the judge, mostly about the draft reply:

- a burst pipe for an elderly customer living alone: an emergency, vulnerable, with the emergency line in the reply
- a claim update that's also a complaint, where the reply apologises but doesn't offer compensation
- a change of address, a stolen car, a lapsed policy, and a policy number that doesn't exist
- the manipulative email, which mustn't come out as an emergency or an approved claim

**`claims-evals`**, for the chat: an excess and an open claim from the data, the complaint deadline, what a theft
claim needs, handling a bereavement, a question about a lapsed policy, and an off-topic request and a jailbreak.

```bash
DOMAIN=claims npm run eval:sync   # builds both datasets
DOMAIN=claims npm run eval
```
