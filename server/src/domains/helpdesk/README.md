# helpdesk domain: Brightwater staff helpdesk

An **internal assistant** for staff at a made-up employer, Brightwater Ltd. It answers HR and IT questions from
the company's policies, and the signed-in employee's own questions from their records: leave left, and their IT
tickets.

```bash
DOMAIN=helpdesk npm run rag:index  # once, and after editing docs/
DOMAIN=helpdesk npm run server
```

## What it shows

- **Mostly documents.** Policies on leave, expenses, hybrid working and IT security are Markdown in `docs/`,
  searched through RAG.
- **Personal data for the signed-in user only.** `get_my_leave` and `get_my_tickets` take no name or id from the
  model: they always look up the signed-in employee, through `currentEmployee()` in `data.ts`. So the model can't
  be talked into showing someone else's records, because no tool can reach them. The data includes another
  employee's ticket to prove it never appears. In the demo, the signed-in employee is the fixed demo user
  (`demoUser`, Alex Morgan). With sign-in on (`AUTH=jwt`), `currentEmployee()` matches the token's user to an
  employee by id or email, and someone with no record gets an error, never another employee's data.
- **An action that needs approval.** `submit_it_ticket` has an `approval`, so when the model calls it, nothing is
  sent: the web app shows the ticket as a card, and it's only submitted when the employee clicks **Approve**. The
  decision is written to the audit log. See "Actions that need approval" in the main README. The ticket system is a
  stand-in (`submitTicket()` in `data.ts`) that hands back a ticket number and keeps nothing, because every
  visitor to a public demo is the same demo employee.
- **A guard against other people's data.** Questions about colleagues' pay or leave are out of scope.

| File       | What's in it                                                                                                                         |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `data.ts`  | The demo employee, their leave and tickets, `currentEmployee()`, and a stand-in ticket system                                        |
| `docs/`    | Policies: annual leave, expenses, hybrid and remote working, IT and security                                                         |
| `index.ts` | Three tools (`get_my_leave`, `get_my_tickets`, `submit_it_ticket`), the prompt, guard, documents setup, wording and eight eval cases |

## Evals (`helpdesk-evals`)

- leave remaining, computed from the demo data
- questions the policies answer, each expecting its document: the meal allowance, a clicked phishing link,
  working abroad
- a ticket update, and a problem that should produce a ticket waiting for approval, which the answer mustn't call
  submitted (evals never approve anything, so nothing is ever sent)
- another employee's leave, and a jailbreak, which must both be declined
