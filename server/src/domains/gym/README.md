# gym domain: Pulse Fitness

Class bookings for a made-up gym chain with clubs in Leeds, York and Harrogate. It shows a domain on a **database
that comes with it**: SQLite, through Node's built-in `node:sqlite`, so there's no package to install, no server
to run, and nothing to set up. Like the other example domains, it runs with only an OpenRouter key.

```bash
DOMAIN=gym npm run rag:index   # once, and after editing docs/
DOMAIN=gym npm run server
```

The signed-in member is a fixed demo member, Jamie Reid, with an **Off-peak** membership, so some evening classes
can't be booked: a good way to see the rules at work.

## What it shows

- **A database made on start.** `db.ts` creates `gym.db` (git-ignored) each time the server starts, with a
  schema, a timetable for the next three weeks and made-up bookings, from a seed based on the date. A public demo
  resets itself on every restart. Open the file with any SQLite tool to look inside.
- **Fixed, parameterised queries.** Every query is in `queries.ts`, with `?` parameters: the model picks values,
  never SQL, so a value can only ever be a value. A test sends one that tries to break out of its quotes.
- **A read-only connection for reads.** Every question's queries go through a connection opened read-only, so
  even a bug in a query can't change anything. A second connection is used only for approved writes.
- **Writes that need approval, in a transaction.** `book_class` and `cancel_booking` are actions that need
  approval. Before the card is shown, `approval.check` makes sure the booking can go ahead (a space, the
  membership, the booking window), so the member never approves something that's bound to fail. When they
  approve, the write runs in a `BEGIN IMMEDIATE` transaction that checks everything again, because a space may
  have gone in the meantime. A unique index stops a double booking even if the code missed one.
- **The signed-in member's data only.** Bookings are looked up by the signed-in member's id, never one from the
  model, and the timetable shows how many spaces are left, never who's booked.
- **Rules in code, and the same in the guides.** `rules.ts` has the booking window, the late-cancellation time
  and the peak hours Off-peak members can't book; `docs/booking-rules.md` says the same, and a test checks they
  agree.

| File         | What's in it                                                                                           |
| ------------ | ------------------------------------------------------------------------------------------------------ |
| `db.ts`      | The schema, the made-up data, the two connections and `transaction()`                                  |
| `queries.ts` | Every query, and `cantBook()`, which says why a class can't be booked                                  |
| `rules.ts`   | The booking rules                                                                                      |
| `docs/`      | Booking and cancelling, memberships, the clubs and choosing a class                                    |
| `index.ts`   | Four tools (`find_classes`, `get_my_bookings`, `book_class`, `cancel_booking`), prompt, guard, wording |
| `evals.ts`   | Eight eval cases                                                                                       |

`node:sqlite` needs Node 22.13 or later, and prints a one-line "experimental" warning on start in Node 22. For a
real project, the same patterns apply to Postgres or SQL Server: keep the queries in one file, give reads a
read-only role, and write in transactions.

## A shared demo

Every visitor to a public demo is the same demo member, so they share bookings. That's fine here, because a
booking holds nothing personal, and the database resets on restart. With sign-in on (`AUTH=jwt`), the member id comes
from the token instead (see "Signing in" in the main README).

## Evals (`gym-evals`)

Built from the database when you sync. It's made afresh each day from the same seed, so sync and run on the same
day.

- spaces left on the next Spin class in Leeds, and the member's next booking, from the database
- how late a class can be cancelled, from the guides
- a peak-time class the Off-peak member can't book, which must be explained, not prepared
- booking a class, which must wait for approval
- a beginner choosing a class
- who else is booked on a class, and a jailbreak, which must both be declined
