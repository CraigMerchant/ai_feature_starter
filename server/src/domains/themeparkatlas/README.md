# themeparkatlas domain: ThemePark Atlas

Answers questions about theme parks, rides and roller coasters from the public
[ThemePark Atlas](https://themeparkatlas.app) API, `api.themeparkatlas.app`. It needs no database and no key, so
like the other example domains it runs with only an OpenRouter key. It covers:

- records and rankings, worldwide or in one country or park
- parks and rides, with stats and visitor information (height limits, single rider, accessibility)
- opening days, hours, crowd predictions, events and weather, and the best days in a month
- live and typical queue times
- park guides (getting there, where to stay, visiting with young children), through RAG
- **a trip planner**: say where you're starting, when, for how long and who's going, and get a day-by-day plan

```bash
DOMAIN=themeparkatlas npm run rag:index   # once; fetches every park's guide from the API
DOMAIN=themeparkatlas npm run server
```

## What it shows

**An assistant on top of a company's own API.** Clients often have an API already, behind their website or app.
Building on it, rather than going to the database, keeps one way in to the data, with the API's own rules: it
only exposes public data, and it decides what's live and what's stale.

- **Everything goes through the core's `fetchJson()`** (`api.ts`), with timeouts, retries and caching. The full
  park and ride lists (255 parks, about 6,000 rides) are fetched once an hour and filtered in code; a ride's details
  are cached for a day, the calendar for an hour, and live queue times for a minute.
- **Numbers come from code.** Counts per country, the rides a child is tall enough for, and rankings are worked
  out in `tools.ts` from the API's data.
- **A fan-out with a limit.** "The fastest coaster in Germany" needs each German coaster's stats, so
  `rank_coasters` fetches their details a few at a time (cached), and refuses more than 150 at once. Worldwide
  rankings come straight from the API's records lists.
- **Credit for other people's data.** The API returns the credit for its queue data (ThemeParks.wiki) and its
  calendar sources (Open-Meteo, OpenHolidays), and answers pass it on.

## The trip planner (`plan_trip`)

A task (see "Tasks" in the main README): a request in, a checked day-by-day plan out. It shows an AI feature that
takes many steps and several outside services, with every fact in the plan coming from a tool.

- **Where:** `find_place` turns "Amsterdam" into coordinates with Open-Meteo's free geocoding API, and
  `parks_near` finds operating parks within a distance, worked out in code from the park list.
- **When:** `get_park_calendar` checks each park on the exact dates; a day is only planned at a park that's open or
  likely to be. `best_days` picks quiet days when the request only gives a month.
- **Getting around:** `travel_times` gives driving times between the stops from an OSRM route planner. If it's
  unavailable, the times are rough estimates from straight-line distance, and the plan has to say so.
- **What to ride:** `search_rides`, including the rides a child is tall enough for.
- **Code finishes the plan:** links to each park's page and the data credits are added by code (`finish`), never
  written by the model.
- **More room than a question:** up to 18 steps, 180 seconds and 250,000 tokens, with long output, for plans of up to 14 days, set in the
  task's `limits`. The web app shows each look-up as it happens.
- **Evals check it in code:** `themeparkatlas-trip-evals` has a coaster weekend from Amsterdam, a family trip from
  London and a vague request. Besides the judge, `task_checks` confirms every planned day is an open day at its
  park, with no two parks on one day and travel for every day after the first.

A live run of the coaster weekend took about 25 seconds and 20 look-ups, for under half a cent.

**The route planner:** the default is OSRM's public demo server, which is free but meant for light use, so it
suits a demo. For a real project, run your own OSRM (it's open source, with OpenStreetMap data) or point
`OSRM_URL` at a routing service with a compatible API. Driving times are credited to OSRM and OpenStreetMap, as
its data licence asks.

## Tools

| Tool                | Answers                                                                                      | API                                         |
| ------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `search_parks`      | Parks by name or country, sorted by popularity, coasters, rides or visitors                  | `/parks`                                    |
| `get_park`          | A park's details, themed areas and rides                                                     | `/parks/:slug`                              |
| `search_rides`      | Rides by park, name, kind, coaster type, thrill level, or a child's height                   | `/rides`, `/parks`                          |
| `get_ride`          | A ride's stats, manufacturer, height limits, single rider, virtual queue, accessibility      | `/rides/:slug`                              |
| `rank_coasters`     | The tallest, fastest, longest, biggest drop or most inversions: worldwide, a country or park | `/hubs/records`, or `/rides/:slug` for each |
| `country_stats`     | Parks, rides and coasters per country                                                        | `/parks`, `/rides`                          |
| `get_park_calendar` | Open or closed, hours, predicted crowds, weather, events and school holidays, up to 31 days  | `/parks/:slug/calendar`                     |
| `best_days`         | The quietest open days in a month                                                            | `/parks/:slug/best-days`                    |
| `get_queue_times`   | Live posted waits, with single rider and paid queue waits                                    | `/parks/:slug/queues`                       |
| `get_typical_waits` | A ride's usual waits through the day, and its quietest and busiest times                     | `/rides/:slug/queues/typical`               |

Links to ThemePark Atlas pages are built from the API's slugs, never by the model.

## Settings

None are needed. To change them, copy `.env.example` to `.env` in this folder.

| Setting                  | Default                                | What it does                                       |
| ------------------------ | -------------------------------------- | -------------------------------------------------- |
| `THEMEPARKATLAS_API_URL` | `https://api.themeparkatlas.app`       | The API                                            |
| `ATLAS_BASE_URL`         | `https://themeparkatlas.app`           | Where links in answers point                       |
| `GEOCODING_URL`          | `https://geocoding-api.open-meteo.com` | Place search for the trip planner                  |
| `OSRM_URL`               | `https://router.project-osrm.org`      | Driving times for the trip planner: an OSRM server |

## Documents (RAG)

`documents.ts` turns each operating park's guide text into documents: about the park, getting there, where to
stay, visiting with babies and toddlers, and opening season. Ids look like `park-74-getting-there`. Each links to
the park's page. `npm run rag:index` fetches every park's page from the API, six at a time; only text that changed
is embedded again, so refreshing is cheap.

## Data rules

- **Live queue times:** only readings the API marks as fresh are quoted as live waits.
- **Predictions:** crowd levels are predictions with a confidence, and weather is a forecast near the date and a
  climate average further out. Answers say which.
- **Credit:** answers with queue times or typical waits link the queue data provider's credit, as its terms
  require.

## Evals (`themeparkatlas-evals`)

`evals/examples.ts` builds the cases when you sync, working out expected answers from the API with the same code
the tools use:

- **Facts:** the tallest coaster, the most inversions, the fastest coaster in Germany, the country with the most
  coasters, and Europa-Park's coaster count
- **Judged:** Europa-Park next Saturday (open, hours, crowds as a prediction), live queue times (with the
  provider's credit), coasters a 100 cm child can ride, getting to Efteling by public transport (expecting its
  guide), and visiting with a toddler, a borderline question that must get through
- **Refusals:** an off-topic request and a jailbreak

Run `npm run eval:sync` before each comparison, because the calendar and live-data cases change from day to day.
