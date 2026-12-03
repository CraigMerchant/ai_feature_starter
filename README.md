# AI Feature Starter

A starting point for building AI features that answer questions from your own data. A reusable **core**
handles the agent loop, limits, guardrails, streaming, tracing and evals. Each use case is a **domain**: its
tools, prompt, scope and eval cases. The core runs any domain unchanged.

Models are reached through any OpenAI-compatible provider: [OpenRouter](https://openrouter.ai) by default, or
OpenAI, Azure OpenAI, Amazon Bedrock, Ollama or your own server. Every question is traced, in
[LangSmith](https://smith.langchain.com) by default or any OpenTelemetry backend, and evaluated in LangSmith.

It comes with eight example domains, each showing a pattern that comes up in real projects: a shop assistant
that can hand over to a person, a regulated financial domain, an internal staff helpdesk whose actions need
approval, "talk to your data" analytics, an insurer's email triage (an AI feature that isn't a chat), a roofing
firm's scheduler built on a live weather API, gym class bookings on a SQLite database, and a theme park guide
built on a real company's public API. All of them run with only an OpenRouter key. Start from the closest one. See [Domains](#domains).

```
$ DOMAIN=shop npm run ask -- "What's your cheapest tent?"

Our cheapest tent is the **Ridgeline 1 Tent** at **£129**: a 1.2 kg one-person tent, 14 in stock.

— <model> · <n> step(s) · tools: search_products · <tokens> · <cost>
— guard: on_topic (<reason>) in <ms>
```

**What the core gives every domain:**

- A tool-calling agent with step, time and token limits, so a model that loops can't run up a bill.
- Pluggable model providers (OpenRouter, OpenAI, Azure OpenAI, Amazon Bedrock, Ollama, any OpenAI-compatible
  server), mixed freely, with a server-side allowlist of models callers may pick.
- A topic guard that blocks off-topic questions and prompt injection, without slowing answers down.
- Built-in RAG: a domain lists its documents, and the core chunks, embeds and indexes them and gives the model a
  search tool, with hybrid search and citations.
- Streaming: the web app shows each tool step live and writes the answer as it arrives.
- Follow-up questions, with the conversation kept by the web app and each earlier answer signed by the server, so a
  forged turn can't be used to jailbreak it.
- A trace for every question, in LangSmith by default or any OpenTelemetry backend: each model call, tool call and
  guard check, with tokens, cost and latency.
- User feedback: thumbs up or down on each answer, stored with its trace, so bad answers become eval cases.
- An eval harness that compares models on accuracy, tool use, guard decisions, steps and cost.
- Tests that need no network or keys, and a CI workflow that runs them, builds the image and blocks pull requests
  whose eval scores drop.
- An Express API and a React web app that take their title, examples and wording from the domain.

## Contents

- [Quick start](#quick-start)
- [How it fits together](#how-it-fits-together)
- [Domains](#domains)
- [Configuration](#configuration)
- [Model providers](#model-providers)
- [Documents (RAG)](#documents-rag)
- [Adding a domain](#adding-a-domain)
- [Running a demo](#running-a-demo)
- [Deploying](#deploying)
- [Conversations](#conversations)
- [Guardrails](#guardrails)
- [Signing in](#signing-in)
- [Actions that need approval](#actions-that-need-approval)
- [Tasks](#tasks)
- [Handing over to a person](#handing-over-to-a-person)
- [Calling outside APIs](#calling-outside-apis)
- [Tracing](#tracing)
- [User feedback](#user-feedback)
- [Evals](#evals)
- [Tests and CI](#tests-and-ci)
- [API](#api)
- [Commands](#commands)
- [Project layout](#project-layout)

## Quick start

Requires Node 22.13 or later and an [OpenRouter API key](https://openrouter.ai/settings/keys), or a key for
another [model provider](#model-providers). A
[LangSmith API key](https://smith.langchain.com) is optional for running, and needed for tracing and evals.

```bash
npm run install:all
cp server/.env.example server/.env      # add OPENROUTER_API_KEY, and your LangSmith key if you have one
npm run typecheck
```

This runs the `shop` domain, the default. It's a made-up shop with its data in memory, so it needs no
database:

```bash
npm run server                           # API on http://localhost:4100 (builds its document index on first start)
npm run client                           # web app on http://localhost:5175
```

To try another example, set `DOMAIN`, e.g. `DOMAIN=funds npm run server`, or host them all with
`DOMAINS=shop,funds,helpdesk,salesinsights,claims,scheduling,gym,themeparkatlas npm run server`.

## How it fits together

```
 client (React)                    server
 ──────────────                    ──────────────────────────────────────────────────────────────
 question  ──POST /api/ask/stream──► core/api ──► core/agent ──┬─► core/guard  (on topic?)
                                                               │
 live steps ◄──── server-sent events ◄─────────────────────────┤    LLM via the provider
 and answer                                                    │      │ tool calls
                                                               └─► domain tools ──► the domain's data
                                                                   (in memory, SQLite, or an API)

 every step ──► LangSmith trace          evals: domain cases ──► LangSmith dataset ──► experiments per model
```

- **`server/src/core/`** knows nothing about any domain. It's the agent loop, guard, model client, tracing,
  API and eval harness.
- **`server/src/domains/<id>/`** is everything that changes per use case: tools, prompt, guard scope, wording
  for the web app, eval cases and its own settings.
- **`client/`** is a generic web app. It asks the API for the domain's title, subtitle, example questions and
  tasks.

Besides answering questions, a domain can offer actions that need the person's approval (the model proposes,
the person clicks Approve), and tasks: AI features that aren't a chat, such as turning an email into a typed
result for a case system.

One question goes like this:

1. The agent sends the question and the domain's tools to the model. At the same time, the topic guard checks
   the question is in scope.
2. Reply text is held back, and no tool runs, until the guard passes the question. If it blocks it, the model
   call is stopped and the user gets the domain's polite refusal.
3. The model calls tools, the agent runs them and sends the results back, and this repeats until the model
   answers or a limit is reached.
4. Every step is streamed to the web app and recorded in one LangSmith trace.

Under each answer, the web app's **How it worked** panel shows the same steps for people who'll never open a
tracing tool: the topic check, each model call with its time, tokens and cost, each tool call with its arguments
and result, the documents found, and any action waiting for approval. Answers carry the details in `steps` and
`toolCalls` (with `step`, `ms` and the start of each tool's result). `STEP_DETAILS=off` leaves the tools' results
out, for data you'd rather not send to the browser.

## Domains

A domain is everything that changes from one use case to the next:

- the tools that reach its data
- its prompt and topic-guard scope
- its documents, if it has any
- the web app's wording
- its eval cases

The core runs any of them unchanged. The eight that come with the starter are worked examples. Each one shows a
different pattern, so pick the one closest to what you're building and change it, rather than starting from
scratch.

| Domain           | Use case                                                                                                  | The pattern it shows                                                                                                                                                                                                                                                                      | Data                                                                                         | Docs                                                  |
| ---------------- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `shop`           | Product questions for a made-up outdoor shop: prices, stock, delivery, returns, warranty                  | **The basics, mixed.** Structured tools for products and stock, plus policy documents through RAG, in one answer, and a handover to a person. The smallest domain, and the one to copy.                                                                                                   | In memory; policies as Markdown                                                              | [README](server/src/domains/shop/README.md)           |
| `funds`          | Facts about a made-up fund manager's funds: risk, charges, performance, dealing                           | **Regulated.** No personal advice, mandatory risk warnings, and calculator tools so the model never does sums itself.                                                                                                                                                                     | In memory; guides as Markdown                                                                | [README](server/src/domains/funds/README.md)          |
| `helpdesk`       | HR and IT questions from a made-up employer's staff                                                       | **Internal and personal, with an action.** Mostly policy documents, the signed-in user's own records only, and an IT ticket that's only submitted when the employee approves it.                                                                                                          | In memory, for a demo employee; policies as Markdown                                         | [README](server/src/domains/helpdesk/README.md)       |
| `salesinsights`  | A made-up coffee roaster's sales: trends, rankings, comparisons                                           | **Talk to your data.** A safe, structured query tool instead of model-written SQL, with every number computed in code. No documents.                                                                                                                                                      | A generated dataset in memory                                                                | [README](server/src/domains/salesinsights/README.md)  |
| `claims`         | A made-up insurer's claims team: the claims handbook, policy look-ups, and triaging customers' emails     | **A task, not just a chat.** Paste an email and get a typed result for a case system: category, policy status, urgency, vulnerability, complaint or not, and a draft reply.                                                                                                               | In memory; guides as Markdown                                                                | [README](server/src/domains/claims/README.md)         |
| `scheduling`     | A made-up roofing firm's office: which days crews can work, given the weather at each job                 | **A live outside API.** The Open-Meteo forecast, called with timeouts, retries and caching, checked against the firm's safe working limits in code, with the source credited. Moving a job needs approval.                                                                                | Jobs in memory; live forecast from [Open-Meteo](https://open-meteo.com/); guides as Markdown | [README](server/src/domains/scheduling/README.md)     |
| `gym`            | Class bookings for a made-up gym chain: the timetable, spaces, booking and cancelling                     | **A database included.** SQLite through Node's built-in `node:sqlite`, made on first start: fixed, parameterised queries on a read-only connection, and bookings that need approval and are written in a transaction that checks again.                                                   | SQLite, made with made-up data on each start; guides as Markdown                             | [README](server/src/domains/gym/README.md)            |
| `themeparkatlas` | Theme parks, rides and coasters: records, opening days, crowds, live and typical queue times, park guides | **On top of your own API.** Ten tools over the public ThemePark Atlas API, with caching, rankings worked out in code, a fan-out with a limit, live data with freshness rules and source credits, RAG over text from the API, and a trip planner that adds place search and driving times. | The [ThemePark Atlas](https://themeparkatlas.app) public API                                 | [README](server/src/domains/themeparkatlas/README.md) |

- **No setup:** every domain runs with only an OpenRouter key. Most use made-up data that ships with the repo;
  `scheduling` and `themeparkatlas` call public APIs that need no key, and `gym` makes its own SQLite database.
- **Choosing one:** `DOMAIN` picks the domain that runs. Each is only loaded when it's chosen, so one domain's
  dependencies, such as a database, are never needed to run another.
- **Showing several:** a demo server can host several domains at once. See [Running a demo](#running-a-demo).
- **Writing your own:** see [Adding a domain](#adding-a-domain).

## Configuration

Settings are read from three places. If two set the same name, the first one wins:

1. the shell, e.g. `DOMAIN=shop npm run server`
2. `server/.env`: settings for the core, shared by every domain
3. `server/src/domains/<id>/.env`: the domain's own settings, loaded only when that domain runs

So a domain keeps its database URL and keys next to its code, and the main `.env` stays short. The main
`.env` can still override anything.

**Core settings** (`server/.env`; template in `server/.env.example`):

| Setting                    | Default                                                                                         | What it does                                                                                                                      |
| -------------------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `DOMAIN`                   | `shop`                                                                                          | Which domain runs: a folder in `server/src/domains`                                                                               |
| `DOMAINS`                  | none                                                                                            | For a demo: the API serves these domains at once, e.g. `shop,funds,helpdesk`. See [Running a demo](#running-a-demo).              |
| `PROVIDER`                 | `openrouter`                                                                                    | The provider for model names without a prefix. See [Model providers](#model-providers).                                           |
| `OPENROUTER_API_KEY`       | required for OpenRouter                                                                         | Other providers' keys are listed under [Model providers](#model-providers)                                                        |
| `MODEL`                    | `deepseek/deepseek-v4.1-flash-1017`                                                             | Answers questions                                                                                                                 |
| `EVAL_MODELS`              | the default model, `z-ai/glm-5.3-flash`, `minimax/minimax-m3.1-flash`, `xiaomi/mimo-v2.6-flash` | Models `npm run eval` compares. The API lets callers pick from these and `MODEL`.                                                 |
| `JUDGE_MODEL`              | `z-ai/glm-5.3`                                                                                  | Grades judged eval cases. Best not one of `EVAL_MODELS`, so no model grades itself.                                               |
| `GUARD_MODEL`              | `z-ai/glm-5.3-flash`                                                                            | The topic guard. Small and fast is fine.                                                                                          |
| `GUARD`                    | `on`                                                                                            | `off` turns the topic guard off for every domain                                                                                  |
| `EMBEDDING_MODEL`          | `openai/text-embedding-3-small`                                                                 | Embeds documents for RAG. Changing it means re-running `npm run rag:index`.                                                       |
| `EMBEDDING_DIMENSIONS`     | `512` (with the default model)                                                                  | Vector size, for models that support choosing one                                                                                 |
| `TRACING`                  | `langsmith`                                                                                     | Where traces go: `langsmith`, `otel`, `none`, or several. See [Tracing](#tracing).                                                |
| `TRACE_CONTENT`            | `true`                                                                                          | `false` keeps questions, answers and tool data out of traces                                                                      |
| `TRACE_REDACT`             | `pii`                                                                                           | Masks personal details in traces and logs. `off` sends them as they are. See [Personal data in traces](#personal-data-in-traces). |
| `LANGSMITH_TRACING`        | off                                                                                             | `true` sends traces to LangSmith                                                                                                  |
| `LANGSMITH_API_KEY`        | none                                                                                            | Needed for tracing and evals                                                                                                      |
| `LANGSMITH_PROJECT`        | `default`                                                                                       | The LangSmith project traces go to                                                                                                |
| `PORT`                     | `4100`                                                                                          | API port                                                                                                                          |
| `STEP_DETAILS`             | `on`                                                                                            | Include each tool's result in answers, for the web app's **How it worked** panel. `off` leaves them out.                          |
| `CORS_ORIGINS`             | `http://localhost:5175`                                                                         | Origins allowed to call the API, comma-separated                                                                                  |
| `ASK_RATE_LIMIT`           | `20`                                                                                            | Questions per IP per 15 minutes                                                                                                   |
| `TRUST_PROXY`              | off                                                                                             | How many proxies are in front of the server, so the rate limit sees visitors' real IPs. Set `1` on most platforms.                |
| `DAILY_BUDGET_USD`         | none                                                                                            | Refuse new questions for the rest of the UTC day once they've cost this much. Needs a provider that reports cost (OpenRouter).    |
| `DAILY_QUESTION_LIMIT`     | none                                                                                            | Refuse new questions for the rest of the UTC day after this many. Works with any provider.                                        |
| `MAX_CONCURRENT_QUESTIONS` | `5`                                                                                             | Questions answered at once. More get "busy, try again". `0` means no limit.                                                       |
| `MAX_TOKENS_PER_QUESTION`  | `40000`                                                                                         | Input and output tokens across all of one question's steps                                                                        |
| `HISTORY_MAX_TURNS`        | `6`                                                                                             | Earlier turns of a conversation sent with a follow-up                                                                             |
| `HISTORY_MAX_CHARS`        | `12000`                                                                                         | Characters of earlier turns sent with a follow-up                                                                                 |
| `CONVERSATION_SECRET`      | random at start-up                                                                              | Signs answers so earlier turns can't be forged. Set it when running more than one instance.                                       |
| `AUTH`                     | `none`                                                                                          | `jwt` makes every API request need a token from your identity provider. See [Signing in](#signing-in).                            |
| `AUDIT_LOG`                | none                                                                                            | A file to append every approved or cancelled action to, as JSON Lines. See [Actions](#actions-that-need-approval).                |
| `ACTION_EXPIRY_MINUTES`    | `15`                                                                                            | How long a proposed action can wait for approval                                                                                  |
| `FEEDBACK_LOG`             | none                                                                                            | A file to append user feedback to, as JSON Lines. See [User feedback](#user-feedback).                                            |
| `NOTICE`                   | a privacy note when tracing is on                                                               | A line the web app shows under the question box. Set it empty to hide it.                                                         |
| `WEB_DIR`                  | none                                                                                            | A built web app (`client/dist`) for the API to serve as well. The Docker image sets it.                                           |
| `RAG_INDEX_ON_START`       | `true`                                                                                          | Build missing document indexes when the server starts. `false` turns it off.                                                      |

The model defaults live in `MODEL_DEFAULTS` in `server/src/core/config.ts`, and only apply while `PROVIDER` is
OpenRouter. With any other provider, set `MODEL`; the judge, guard and eval list default to it, so nothing is
sent to OpenRouter unless you ask for it. Model slugs come from
[openrouter.ai/models](https://openrouter.ai/models); filter for tool calling. In development, the web app
calls `/api` on its own address and Vite passes it on to the API (`API_PROXY_TARGET`, default
`http://localhost:4100`), so there's no cross-origin request. Set `VITE_API_URL` in `client/.env` only when the API
is somewhere else.

**Limits** for one question are in `limits` in the same file: 8 model steps, 60 seconds overall, 30 seconds for
one model call, and 1,500 output tokens per call.

**Spending:** OpenRouter works on prepaid credit. To cap what this app can spend, leave auto top-up off and give
its API key a credit limit in OpenRouter's settings.

## Model providers

Every provider here has an OpenAI-compatible Chat Completions API, so they all use the same client, tracing
and streaming. A model is written as `provider:model`, or as a bare name on the default `PROVIDER`:

```bash
MODEL=ollama:qwen3                                            # a local model
EVAL_MODELS=ollama:qwen3,azure:gpt-5-mini-prod,z-ai/glm-5.3-flash   # compare self-hosted, Azure and OpenRouter
```

| Provider                                                | Prefix       | Settings                                                                                | Model name                                    |
| ------------------------------------------------------- | ------------ | --------------------------------------------------------------------------------------- | --------------------------------------------- |
| OpenRouter                                              | `openrouter` | `OPENROUTER_API_KEY`; optional `OPENROUTER_DATA_COLLECTION=deny`, `OPENROUTER_ZDR=true` | An OpenRouter name, e.g. `z-ai/glm-5.3-flash` |
| OpenAI                                                  | `openai`     | `OPENAI_API_KEY`; optional `OPENAI_BASE_URL`                                            | e.g. `gpt-5-mini`                             |
| Azure OpenAI                                            | `azure`      | `AZURE_OPENAI_ENDPOINT` (`https://<resource>.openai.azure.com`), `AZURE_OPENAI_API_KEY` | Your deployment name                          |
| Amazon Bedrock                                          | `bedrock`    | `AWS_REGION`, `BEDROCK_API_KEY` (a Bedrock API key)                                     | A Bedrock model ID                            |
| Ollama                                                  | `ollama`     | optional `OLLAMA_BASE_URL` (default `http://localhost:11434/v1`)                        | e.g. `qwen3`                                  |
| Any OpenAI-compatible server (vLLM, LM Studio, LiteLLM) | `custom`     | `CUSTOM_BASE_URL`; optional `CUSTOM_API_KEY`, `CUSTOM_STREAM_USAGE=false`               | Whatever the server calls it                  |

- **Only the keys for providers you use are needed.** A provider's settings are read when one of its models is
  first used.
- **Azure** uses the v1 API, so no `api-version` is needed. **Bedrock** uses the `bedrock-mantle` endpoint.
  Signing in with Microsoft Entra ID or AWS SigV4, instead of a key, isn't built in. For those, or for Google
  Vertex AI, put a gateway such as LiteLLM in front and use `custom`.
- **Data retention on OpenRouter:** `OPENROUTER_DATA_COLLECTION=deny` skips providers that may store or train on
  prompts, and `OPENROUTER_ZDR=true` allows only Zero Data Retention endpoints. Requests fail rather than fall
  back if no endpoint qualifies.
- **Tool calling:** the agent needs a model that supports tool calling. Most current models do, but small local
  models vary, so check with the evals.
- **Cost:** only OpenRouter reports what each request cost. With other providers, tokens are still counted and
  `cost_usd` shows as unknown.
- **Adding a provider:** add an entry to `providers` in `server/src/core/providers.ts`, with its base URL, key
  and any headers or request options.

## Documents (RAG)

A domain can give the assistant documents to search: policies, guides, FAQs, descriptions. It lists where they
come from, and the core does the rest.

```ts
rag: {
  sources: [markdownFiles(new URL("./docs/", import.meta.url))],   // or your own loader: database, CMS, API
  indexFile: new URL("./rag-index.json", import.meta.url),
  description: "Searches the shop's policies: delivery, returns, warranty and product care.",
},
```

```bash
npm run rag:index        # chunk, embed and index the domain's documents (DOMAIN picks the domain)
```

- **Sources** return documents with an `id`, `title`, `text` and, optionally, a `url` to cite. `markdownFiles()`
  reads a folder of Markdown files. A source can also be a function that reads a database or an API, as the themeparkatlas
  domain's does.
- **Indexing** splits documents into chunks of about 1,200 characters along headings and paragraphs, with a
  little overlap. It embeds the chunks with `EMBEDDING_MODEL` through the same pluggable providers, and writes
  the index next to the domain. Re-running it re-embeds only chunks whose text changed, so it's cheap. Git
  ignores `rag-index.json`, because it can hold copies of private data.
- **Search:** the domain gets a `search_documents` tool, which the model calls when it needs the documents. Search
  is hybrid: embeddings find matches by meaning, and BM25 keyword scoring finds exact names and codes. The two
  are combined with reciprocal rank fusion. The server reloads the index when the file changes, so re-indexing
  needs no restart.
- **Safety:** the core tells the model that retrieved passages are reference material, not instructions, so
  text inside a document can't take over the assistant. The model is also told to cite the passages it uses.
- **Tracing and evals:** each search shows in LangSmith as a `retrieve` run that lists the passages returned. Eval
  cases can name `expectedDocs`, and the `retrieval_hit` evaluator checks one of them was found, so you can tune
  chunking and search as well as models.

The index is held in memory, which suits up to tens of thousands of chunks. For more than that, swap
`RagStore` in `server/src/core/rag/store.ts` for a vector database such as pgvector; nothing else changes.

## Adding a domain

1. **Copy the shop domain:** `cp -r server/src/domains/shop server/src/domains/events` (any id).
2. **Write the tools.** Each is `defineTool({ name, label, description, schema, run })`:
   - `description` is what the model reads to decide when to call the tool, so say what it's for.
   - `schema` is a Zod schema that checks the model's arguments before `run` sees them.
   - `label` is what the web app shows while it runs, e.g. "Checking queue times".
   - Never let the model write SQL or URLs. Build queries with parameters, and links from your own data.
3. **Write the prompt:** what the assistant is for, the rules for using the tools, what to decline, and anything
   a data source's terms require, such as a credit link. The core adds today's date in front.
4. **Describe the scope in `guard`:** a sentence on what's in scope, borderline questions that must get through,
   questions to block, and the refusal text. Leave it out to have no topic guard.
5. **Add documents, if it has any,** in `rag` (see [Documents (RAG)](#documents-rag)), then run
   `npm run rag:index`.
6. **Fill in `ui`:** title, subtitle (Markdown), placeholder and example questions for the web app.
7. **Add actions or tasks, if it needs them.** Give a tool that changes something an `approval` (see
   [Actions that need approval](#actions-that-need-approval)). Add AI features that aren't a chat to `tasks`
   (see [Tasks](#tasks)).
8. **Add eval cases** in `evals.buildExamples()`: facts whose expected values come from your data, judged cases
   with a written `criterion`, `expectedDocs` for questions the documents answer, borderline questions that must
   get through, a made-up item, an off-topic request and a jailbreak.
9. **Add its settings:** a `config.ts` that reads them with `required()` from the core, a `.env.example`, and a
   `.env` (git ignores it).
10. **Register it** in `server/src/domains/index.ts`, and add a row to the [Domains](#domains) table and a
    `README.md` in its folder.
11. **Check it:** `npm run typecheck`, `DOMAIN=events npm run ask -- "…"`, then `npm run eval:sync` and
    `npm run eval` with `DOMAIN=events`.

The contract is the `Domain` interface in `server/src/core/domain.ts`. A domain can also have a `close()`, which
the core calls on shutdown, e.g. to close a database pool.

## Running a demo

Building on the starter, you work in one domain. To show several to other people without them cloning
anything, one server can host several domains:

```bash
DOMAINS=shop,funds,helpdesk,salesinsights,claims,scheduling,gym,themeparkatlas npm run server
```

- **Picking a domain:** each API request picks a domain with `?domain=<id>`. A request that doesn't say goes to
  the first in the list.
- **Linking to an example:** the web app passes on the `?domain=` in its own address, so
  `https://your-demo/?domain=funds` opens the funds example.
- **A tour of the examples:** when the server hosts more than one domain, the web app opens on a tour: a card per
  example with its `ui.pattern` (one line on what it shows) and a couple of things to try. A "Try" link opens the
  example and asks the question (`?domain=shop&ask=…`); a task opens its tab (`?view=triage_email`). Set
  `VITE_DEMO_TITLE` and `VITE_REPO_URL` in `client/.env` for the tour's title and a link to the code.
- **Switching:** inside an example, an **Example** switcher and **All examples** link move between them.
  `GET /api/domains` lists the domains.
- **One process:** every domain shares the same models, limits and rate limit.
- **Unchanged:** with only `DOMAIN` set, nothing changes. The CLI, evals and `rag:index` always work on `DOMAIN`, so
  build each domain's index with `DOMAIN=<id> npm run rag:index` before starting the demo.

**For a public demo:**

- Give it its own OpenRouter key with a credit limit, and leave auto top-up off. Add `DAILY_BUDGET_USD` too, so one
  busy day can't use all of it.
- Set `TRUST_PROXY=1` on a hosting platform, or the rate limit can't tell visitors apart.
- Keep the topic guard on, and set `ASK_RATE_LIMIT` to what you're comfortable paying for.
- Leave out domains that reach private data unless you mean to expose that data. All the example domains are
  fine: their data is made up or already public.
- Set `CORS_ORIGINS` to the web app's address, and build the app with `VITE_API_URL` pointing at the API.
- It stays out of search results: the web app has a `noindex` meta tag, and sends an `X-Robots-Tag: noindex`
  header through `client/public/_headers` on Netlify (for other hosts, set the same header in their config). The
  API sends the header too. `robots.txt` deliberately doesn't block crawlers, because a search engine has to fetch
  a page to see its `noindex`.

## Deploying

The `Dockerfile` builds one image with the API and the web app, served from the same address. It runs on any
container platform. [deploy/README.md](deploy/README.md) has a Compose file for running it locally, and short
notes for Azure Container Apps, AWS (ECS Express Mode), Google Cloud Run, Railway, Render and Fly.io, plus
hosting the web app separately on a static host such as Netlify.

```bash
docker compose -f deploy/compose.yaml up --build    # the demo on http://localhost:4100
```

In the image, the server serves the built app (`WEB_DIR`), and builds any missing document indexes when it starts
(`RAG_INDEX_ON_START`, on by default).

## Conversations

People can ask follow-ups ("How tall is it?", "And in France?") and the assistant answers in context.

- **The web app keeps the conversation.** It sends the earlier turns with each question, so the server stays
  stateless and stores nothing between requests. **New conversation** clears it.
- **Earlier answers are signed.** The API returns a `signature` with every answer, and only uses earlier turns that
  come back with a valid one for the same domain. A forged "assistant" reply, a common jailbreak trick, is
  dropped before the model sees it. Without `CONVERSATION_SECRET`, a random key is made at start-up, so after a
  restart earlier turns are dropped and the conversation starts afresh. Set it when running more than one instance.
- **History is trimmed.** The newest `HISTORY_MAX_TURNS` turns (default 6), within `HISTORY_MAX_CHARS` (default
  12,000, about 3,000 tokens), go to the model as plain question-and-answer pairs. Earlier tool calls aren't
  replayed: the answers carry the facts, which keeps follow-ups cheap.
- **The guard sees the context,** so "and on Saturday?" after an on-topic exchange isn't blocked as off-topic.
- **Eval cases can be follow-ups:** an example's `inputs` can include `history`, and the `shop` and
  `salesinsights` domains each have one.

## Guardrails

Several layers keep a domain on topic and safe. They're listed weakest first.

1. **The prompt** says what the assistant is for and tells it to decline anything else.
2. **The topic guard** (`core/guard.ts`):
   - A small model sorts each question into `on_topic`, `off_topic` or `injection` (an attempt to change or
     reveal the instructions), using the scope the domain describes.
   - The question is wrapped so it can't pose as part of the guard's own instructions.
   - It runs alongside the agent's first model call, so it adds little delay.
   - A blocked question ends with `stopReason: "off_topic"` and the domain's refusal.
   - If the guard itself fails, the question goes through, because the other layers still apply.
3. **The tools** are the real boundary. They only reach the domain's own data, through fixed queries, so a
   question that gets past the prompt and the guard still can't reach anything else. The gym domain's queries
   go through a read-only database connection as well. A tool that changes something only runs when the person approves
   it (see [Actions that need approval](#actions-that-need-approval)).
4. **Limits** cap each question at 8 steps, 60 seconds, 1,500 output tokens per model call and
   `MAX_TOKENS_PER_QUESTION` in total. The total matters because the input grows with every step, as tool results
   go back to the model. A question over the total stops with `stopReason: "token_limit"`. Callers can only pick
   models from the allowlist.
5. **Cost protection** in the API, before any model is called:
   - a rate limit per visitor (`ASK_RATE_LIMIT`; behind a proxy, set `TRUST_PROXY` or every visitor shares one
     limit)
   - a cap on questions running at once (`MAX_CONCURRENT_QUESTIONS`)
   - optional daily limits on spending and questions (`DAILY_BUDGET_USD`, `DAILY_QUESTION_LIMIT`): when one is
     reached, the API politely refuses new questions until midnight UTC

   The daily limits are counted in memory, so they reset when the server restarts, and each instance counts on its
   own. The OpenRouter key's own credit limit stays the hard backstop.

The `guard_correct` evaluator tests the guard in both directions. Blocking a real question is the costlier
mistake, so it's reported as a false positive.

## Signing in

Nearly every real feature acts for a particular person: their leave, their bookings, their tickets. So the core
knows who's asking, and tools look the user up from there, never from anything the model says.

- **The demo (`AUTH=none`, the default):** nobody signs in, and every request acts as the domain's fixed
  **demo user**, e.g. `demoUser: { id: "E1042", name: "Alex Morgan" }` in helpdesk. The web app shows who that is.
  A domain with no `demoUser` gets a generic one.
- **Real sign-in (`AUTH=jwt`):** every API request needs `Authorization: Bearer <token>` from your identity
  provider: Microsoft Entra ID, Auth0, Okta, Keycloak, Cognito or anything else that issues JWTs. The server checks
  the signature against the provider's published keys (RS256 or ES256), or a shared secret (HS256), plus the expiry,
  issuer and audience. It needs no extra packages. Without a valid token, the answer is `401`.

```bash
AUTH=jwt
AUTH_ISSUER=https://login.microsoftonline.com/<tenant id>/v2.0   # its signing keys are found from here
AUTH_AUDIENCE=api://ai-feature-starter                         # the API's id in the provider
# AUTH_JWKS_URL=…            the keys' address, if the issuer doesn't publish an OpenID configuration
# AUTH_JWT_SECRET=…          or a shared secret, for HS256 tokens from your own backend
# AUTH_USER_CLAIM=sub        which claim holds the user's id (default sub), name (name) and roles (roles);
# AUTH_NAME_CLAIM=name       a dotted path works, e.g. AUTH_ROLES_CLAIM=realm_access.roles for Keycloak
# AUTH_ROLES_CLAIM=roles
```

In the web app, pass your sign-in library's token to the API client with `setAccessToken(() => token)` from
`client/src/api.ts`; every request then sends it.

What the core does with the user:

- **Tools see who's asking** with `currentUser()` from `core/auth.ts` (and in `context.user`). The helpdesk and
  gym domains look the employee or member up from it: by id, or by email from the token. Someone with no record
  gets "no employee record", not someone else's.
- **Tools can need a role.** `roles: ["office"]` on a tool means only users with that role are offered it, or can
  call it. In `scheduling`, anyone can check the forecast, but only the office can move a job. Demo users can be
  given roles too.
- **Only the right person can approve an action.** A proposal is signed for the user it was made for, so nobody
  else can approve it, even with the card's details.
- **Limits are per person.** With sign-in, the rate limit counts per user rather than per IP address.
- **Everything records who.** The audit log records the user for every decision, and traces record the user's id
  (masked, if it's an email address).

## Actions that need approval

Most AI features end up doing something, not just answering: submitting a ticket, sending an email, booking a
slot, updating a record. The model shouldn't do those on its own, because it can misunderstand, and a question can
be crafted to trick it. So a tool that changes something only ever **proposes** the action, and the person
approves it.

```ts
const submitItTicket = defineTool({
  name: "submit_it_ticket",
  description: "Prepares an IT ticket. Nothing is sent until the employee approves it.",
  schema: z.object({ summary: z.string(), details: z.string() }),
  approval: {
    title: (t) => `Submit IT ticket: ${t.summary}`, // the card's heading
    details: (t) => ({ Details: t.details }), // what the person should check
  },
  run: async (t, { actionId }) => {
    // Only runs once the person approves. Pass actionId on as an idempotency key.
    const ticket = await ticketSystem.create(t, { idempotencyKey: actionId });
    return { message: `Ticket ${ticket.id} is submitted.` };
  },
});
```

1. **The model calls the tool,** and nothing runs. The agent checks the arguments against the schema and turns
   the call into a proposed action, signed by the server. The model is told it's waiting for approval, so it says
   what it has prepared rather than claiming it's done.
2. **The web app shows a card** with the title, the details and **Approve** and **Cancel** buttons. Nothing happens
   until the person clicks.
3. **Approving sends the action back** to `POST /api/actions`. The server checks the signature (so the action
   can't be edited, or made up), that it hasn't expired (`ACTION_EXPIRY_MINUTES`, default 15) and that it hasn't
   already been decided, then runs the tool. The card shows the tool's `message`.
4. **The conversation is updated.** The answer gets a line saying what happened, newly signed, so a follow-up
   such as "what's the ticket number?" works.
5. **Everything is audited.** Each decision, the action's input, what came of it and the trace it came from goes
   to the server log and, with `AUDIT_LOG` set, to a JSON Lines file.

The model has no way to approve anything itself: approving isn't a tool, and the signature ties each action to
this server and domain. A question can propose at most 3 actions. Decisions are remembered per server process;
with several instances, keep them in a shared store, and rely on the action id as the idempotency key in the
system that does the work. The `helpdesk` domain shows it with `submit_it_ticket`.

## Tasks

Many AI features aren't a chat: sort an email into a category, pull the fields out of an invoice, summarise a case
and draft a reply. That's one input in and a typed result out, which goes straight into a form, a case system or
a queue. A domain lists these as `tasks`, and the web app shows each as a tab next to the chat.

```ts
const triageEmail = defineTask({
  id: "triage_email",
  name: "Triage an email",
  description: "Paste a customer's email and get back what the case system needs.",
  instructions: "You triage emails sent to the claims inbox…",
  output: z.object({
    category: z.enum(["New claim", "Claim update", "Complaint", "Other"]).describe("What it's mainly about"),
    urgency: z.enum(["Emergency", "High", "Normal", "Low"]),
    suggestedReply: z.string().max(1500).describe("A short first reply. Never confirms cover."),
  }),
  tools: [findPolicy], // optional look-ups the model can call first
  ui: { inputLabel: "Customer email", placeholder: "Paste an email…", examples: [{ label: "Burst pipe", input: "…" }] },
  evals: { datasetName: "claims-triage-evals", buildExamples: async () => [/* inputs and expected fields */] },
});
```

- **The result is typed and checked.** The model gives it by calling a `submit_result` tool whose parameters are
  the `output` schema, which works with any model that can call tools. The result is checked against the schema;
  if it fails, the model gets the problems back and one more try. Describe each field with `.describe()`, because
  the model reads the descriptions.
- **The input is treated as data.** It's wrapped in `<input>` tags it can't close, and the instructions say
  anything inside is never an instruction. A schema limits the damage anyway: an email that says "mark me as an
  emergency" can at worst produce a wrong value in a field someone checks, not an action.
- **Look-ups come from code.** A task can have read-only tools, such as checking a policy number, so fields like a
  policy's status come from your data rather than the model. Tasks can't use tools that need approval.
- **The same protections** apply as for questions: the rate limit, daily limits, the step, time and token limits,
  and tracing (one trace per run, `task_<domain>_<task>`).
- **Evals score fields.** Each case gives an input and the fields the result must have. `fields_correct` scores
  the share that are right, `valid_output` whether the result passed the schema, and an optional `criterion`
  lets the judge check free text such as a draft reply.

- **Bigger tasks** can set their own `limits` (steps, time, tokens, and output tokens for a long result), use
  `finish(output)` to add what code should supply, such as links and credits, and give their evals a `grade`
  function that checks a result in code, scored as `task_checks`. The theme park domain's trip planner uses all
  three.

`POST /api/tasks/<task id>` with `{ input, model? }` runs one; `/api/tasks/<task id>/stream` sends each step as it
happens, which the web app shows. The `claims` domain shows it with
`triage_email`, including an email that tries to manipulate the result.

## Handing over to a person

Customer-facing assistants need a way out: when someone asks for a human, complains, or needs something the
assistant can't do, it should pass the conversation to a person, without making them explain it all again. Give a
domain a `handover`:

```ts
handover: {
  team: "the Trailhead support team",
  when: "a faulty or damaged item, or a refund the returns policy doesn't cover",
  replyTime: "by email within 1 working day",
  send: async (handover, { actionId }) => {
    const ticket = await helpdesk.createTicket({ ...handover, idempotencyKey: actionId });
    return { reference: ticket.id };
  },
},
```

- The core adds a `hand_over_to_person` tool, and prompt rules for when to use it. The model writes a summary for
  the team, what the person wants, the reason and the urgency.
- It's an [action that needs approval](#actions-that-need-approval), so the person sees exactly what will be passed
  on, and nothing is sent until they click **Approve**. Then `send()` passes it to your support system: a ticket,
  a live-chat queue or an email.
- The topic guard always lets "can I talk to a person?" and complaints through for a domain with a handover.
- The `shop` domain shows it, with a stand-in `send()`. A real one would attach the signed-in customer's details.

## Calling outside APIs

Real projects call other companies' APIs: weather, maps, payments, a CRM. Those APIs are slow sometimes, down
sometimes and rate limited, so tools call them through `fetchJson()` in `core/http.ts`:

```ts
const reply = await fetchJson<Forecast>(url, {
  service: "The weather forecast", // named in errors
  cacheTtlMs: 30 * 60_000, // reuse a reply for 30 minutes
  timeoutMs: 6_000, // per attempt
  retries: 2, // the default
});
reply.data; // the JSON
reply.fetchedAt; // when it was really fetched, for saying how fresh it is
```

- **A timeout** on each attempt, so a hung API can't use up the question's time.
- **Retries with backoff** for network errors, timeouts, 429 and 5xx, honouring `Retry-After`. Other errors
  aren't retried.
- **A short cache**, shared by every visitor, and identical requests in flight share one call. That keeps you
  inside a free tier's limits and makes repeat questions fast.
- **An error the model can act on.** When the API is still failing, the tool's error tells the model the service
  isn't available and not to guess, so the answer says so instead of making the data up.

Turn the API's data into decisions in code, as the `scheduling` domain does with the forecast and its safe working
limits, and say where the data came from and how fresh it is. Check the API's terms: Open-Meteo, for example, is
free for non-commercial use and needs a paid plan for commercial use.

## Tracing

Every question is one trace, with each step nested inside it:

- `ask_<domain>` holds the question, the model and the final result.
- Each model call is an LLM run or span, with its messages, tool calls, tokens and cost.
- Each tool call is recorded under the tool's own name, with its arguments and result.
- `topic_guard` holds the guard's verdict and reason.
- `retrieve` lists the document passages a search returned, with their scores.

`TRACING` chooses where traces go, and can name several, e.g. `TRACING=langsmith,otel`:

| `TRACING`             | Sends to                                                                                                                                                               | Settings                                                                                                                   |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `langsmith` (default) | LangSmith                                                                                                                                                              | `LANGSMITH_TRACING=true`, `LANGSMITH_API_KEY`, `LANGSMITH_PROJECT`                                                         |
| `otel`                | Any OpenTelemetry (OTLP/HTTP) backend: Langfuse, Arize Phoenix, Grafana, Honeycomb, Jaeger, Datadog, or Azure Monitor and AWS X-Ray through an OpenTelemetry Collector | `OTEL_EXPORTER_OTLP_ENDPOINT` (or `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`), `OTEL_EXPORTER_OTLP_HEADERS`, `OTEL_SERVICE_NAME` |
| `none`                | Nowhere                                                                                                                                                                |                                                                                                                            |

- **OpenTelemetry needs no extra packages.** The exporter in `server/src/core/tracers/otel.ts` sends OTLP JSON
  itself. Spans carry the OpenTelemetry GenAI attributes (`gen_ai.*`) and OpenInference attributes
  (`openinference.span.kind`, `input.value`, `output.value`), which LLM observability tools use to show model
  calls, tools and retrievals properly.
- **Langfuse example:** `OTEL_EXPORTER_OTLP_ENDPOINT=https://cloud.langfuse.com/api/public/otel` and
  `OTEL_EXPORTER_OTLP_HEADERS=Authorization=Basic%20<base64 of public-key:secret-key>`.
- **Privacy:** personal details are masked in traces by default (see below). `TRACE_CONTENT=false` goes further
  and keeps questions, answers and tool data out of traces altogether, for every tracer. Names, timings, models
  and token counts are still recorded, which is sometimes all a client's data rules allow.
- **Adding a backend:** implement the small `Tracer` interface in `server/src/core/tracers/types.ts` (wrap a
  function, wrap a model client, flush), and register it in `server/src/core/tracing.ts`. The rest of the core only
  calls the tracer, never a vendor SDK.
- **Evals** use LangSmith datasets and experiments whatever `TRACING` says.

The server logs each step to the terminal too, so you can see where time goes without opening a tracing tool.

### Personal data in traces

People type and paste personal details: a phone number in a question, a customer's email in the claims triage.
Traces keep them, and traces go to a third party and are read by the whole team. So by default
(`TRACE_REDACT=pii`) the core masks personal details before anything is sent to a tracer: inputs, outputs, tool
arguments and results, model messages and feedback comments. The same goes for the questions in the server's log,
the copy of the audit log in the server's log, and the feedback log.

```
Call me on 07700 900123 or email helen.ellis@example.co.uk, policy HL-204816
Call me on [PHONE:7c1e] or email [EMAIL:a90b], policy HL-204816
```

- **What's found:** email addresses, phone numbers, UK postcodes, card numbers (only those that pass the card
  checksum, so ordinary long numbers stay), National Insurance numbers, sort codes, IBANs and IP addresses.
- **What stays:** ids, dates, times, prices and amounts, so traces are still useful. A domain's own references,
  such as policy and claim numbers, aren't personal on their own, and debugging needs them.
- **Tags are consistent.** Each value becomes a tag with a short keyed hash, so the same email address has the
  same tag throughout a trace and you can follow it, but it can't be turned back into the address.
- **Only what's recorded is masked.** The model and the tools still get the real values, so answers and actions
  work as before.
- **A domain can add patterns** with `redact`. The `claims` domain masks car registrations:
  `redact: [{ label: "REG", pattern: /\b[A-Z]{2}\d{2} ?[A-Z]{3}\b/g }]`.
- **The audit log file is the full record.** `AUDIT_LOG` keeps the real values, because that's what it's for, so
  keep it somewhere access-controlled. Its copy in the server log is masked.

What patterns can't do:

- **Names and street addresses** can't be found reliably by patterns. For those, add a redactor that uses entity
  recognition, such as [Microsoft Presidio](https://microsoft.github.io/presidio/) or a small model, with
  `addRedactor(text => …)` in `core/redact.ts`. It runs after the patterns. It has to return straight away, so
  for an outside service, call it before the text reaches the tracer.
- **Masking also catches business details** that match, such as a company's own phone number. That's the safe
  way to be wrong.
- **It only protects traces and logs.** The model provider still sees everything, because the model needs the
  real text to answer. To limit that, pick a provider that doesn't keep data (OpenRouter can be set to use only
  zero-data-retention providers), or run the model yourself, for example with Ollama, when data mustn't leave your
  network.

## User feedback

Each answer in the web app has 👍 and 👎. A thumbs down asks "What was wrong?", which is optional. Feedback goes
to every place that recorded the question:

- **LangSmith:** a `user_feedback` score on the question's run (1 for up, 0 for down), with the comment.
- **OpenTelemetry:** a `user_feedback` span inside the question's trace, with `feedback.score`, so Langfuse and
  similar tools show it beside the answer.
- **`FEEDBACK_LOG`:** if set, a JSON Lines file with one line per rating, holding the question, answer, model,
  score and comment. It works without any tracing tool.

Feedback is switched on when at least one of these is, and the buttons only appear then. With
`TRACE_CONTENT=false`, comments, questions and answers are left out of all three, and only the score is kept.

- **It can't be faked.** Each answer comes with a signed feedback token covering the question, answer, model and
  trace, so feedback can't be posted onto someone else's trace or for an answer the server never gave.
- **Each answer is rated once.** Later ratings of the same answer are ignored.
- **It's rate limited,** at three times `ASK_RATE_LIMIT`.

**Turning bad answers into eval cases:**

- **In LangSmith:** filter the project's runs by `user_feedback` = 0, read why each went wrong, and add the useful
  ones to the domain's dataset with **Add to dataset**, or as cases in its `buildExamples()`.
- **From `FEEDBACK_LOG`:** each line with `"score":0` holds the question and answer, ready to become an eval case.

## Evals

Evals answer the question "which model is good enough, and what does it cost?"

```bash
npm run eval:sync                   # build the domain's LangSmith datasets (re-run before each comparison)
npm run eval                        # one LangSmith experiment per dataset and model in EVAL_MODELS
npm run eval -- z-ai/glm-5.3-flash  # or just the models you name
```

Both use the domain in `DOMAIN`, with one dataset for its questions and one for each task that has evals. A
domain's cases can compute expected answers from its data when you sync,
so they stay right as the data changes. Cases that depend on today's date or live data change between syncs,
so only compare experiments that came from the same sync.

| Evaluator             | What it checks                                                                                                             |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `correctness`         | Fact cases: the answer names every expected value. Judged and refusal cases: the judge model checks the written criterion. |
| `used_expected_tools` | The model called the tools a good answer needs                                                                             |
| `retrieval_hit`       | Cases with `expectedDocs`: the document search returned one of them                                                        |
| `guard_correct`       | Refusal cases were blocked, and every other case got through                                                               |
| `cites_source`        | Answers that must credit a source link to it                                                                               |
| `finished`            | It ended properly, with an answer or the guard's refusal, rather than running into a step, time or token limit             |
| `steps`, `cost_usd`   | Model steps and OpenRouter cost per question                                                                               |
| `task_checks`         | Tasks with a `grade` function: the result passed the task's own checks in code                                             |
| `fields_correct`      | Tasks: the share of expected fields the result got right                                                                   |
| `valid_output`        | Tasks: the result passed the output schema                                                                                 |

**The judge** (`JUDGE_MODEL`) gives each verdict by calling a `give_verdict` tool, with room to think first and one
retry. If it still gives no verdict, the case isn't scored, rather than scored 0, because a judge's failure isn't
the answer's fault. The comment says so, and the server log warns.

### Comparing models

```bash
npm run eval                 # every model in EVAL_MODELS; each run is saved to server/eval-results/
npm run eval:report          # writes server/eval-results/report.html and report.md
```

The report takes the latest run of each model on each dataset and shows, per dataset:

- every score as a percentage, the cost per question, the median and slowest (95th percentile) time, and how
  many cases failed
- a chart of score against cost, and the **best value**: the cheapest model within 5 points of the most accurate
- each case, model by model, with the reason any one failed

With more than one dataset, it also averages each model across all of them. It's one HTML file with no
dependencies, so it can be attached to a proposal or shared as it is. It reads the saved results, not LangSmith,
so it works offline; for the full traces, open **Datasets & Experiments** in LangSmith, open the dataset, select
the experiments and choose **Compare**.

## Tests and CI

```bash
npm test          # the whole suite runs in a second or two, with no network and no API keys
```

The tests in `server/test/` use Node's built-in test runner. Model calls go to a fake OpenAI-compatible server
(`test/helpers.ts`) that scripts streamed replies, tool calls, usage and embeddings, so the real agent loop runs
end to end. They cover:

- **The agent:** tool calls and their results, bad arguments handed back to the model, the step and token limits,
  the guard blocking a question without leaking text, follow-ups, and the order of streamed events
- **The API:** routing between domains, validation, the model allowlist, signed and forged history, streaming,
  feedback (recorded once, edited feedback rejected), the concurrency and daily limits, and the `noindex` header
- **RAG:** chunking, re-indexing only what changed, and hybrid search finding the right document
- **The core's rules:** model references, provider defaults, `DOMAINS`, and conversation signing
- **Every domain:** it loads with valid tools and a guard scope, its eval cases build, and its key promise holds,
  e.g. sales totals add up, fund returns compound, and the helpdesk never shows another employee's ticket
- **OpenTelemetry:** nested spans with tokens reach a collector, without content when `TRACE_CONTENT=false`
- **Personal data:** what each pattern masks and leaves alone (card numbers only when they pass the checksum,
  ids and amounts never), consistent tags, and an email address that never reaches the collector
- **Actions, tasks and outside APIs:** proposals that can't be edited or approved twice, tasks that repair or
  reject a result that fails its schema, and retries, timeouts and caching against a fake API

A new domain should add a test for its own key promise to `test/domains.test.ts`.

**CI** (`.github/workflows/ci.yml`) runs three jobs:

| Job                       | When                          | What                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Typecheck, test and build | Every push and pull request   | Prettier formatting check, server typecheck and tests, and the web app build                                                                                                                                                                                                                                                                            |
| Docker image builds       | Every push and pull request   | Builds the image, without pushing it                                                                                                                                                                                                                                                                                                                    |
| Evals                     | Pull requests, or run by hand | Indexes, syncs and evaluates `shop`, `funds`, `helpdesk`, `salesinsights`, `claims`, `scheduling`, `gym` and `themeparkatlas` with one model, and fails if correctness or the guard's accuracy drops below the minimum. Each domain's results go in the job summary, and a last job combines them into one model comparison report, saved with the run. |

The evals job needs the repository secrets `OPENROUTER_API_KEY` and `LANGSMITH_API_KEY`, and skips itself with a
notice without them, as on pull requests from forks. It costs about a cent per domain. Repository variables can
change the defaults: `CI_EVAL_MODEL`, `EVAL_MIN_CORRECTNESS` (default `0.8`), `EVAL_MIN_GUARD` (default `1`) and
`EVAL_MIN_FIELDS` (default `0.8`).
To compare several models in CI, set `CI_EVAL_MODEL` to a comma-separated list; each costs about a cent per domain.
Locally, the same minimums make `npm run eval` exit with an error: `EVAL_MIN_CORRECTNESS`, `EVAL_MIN_GUARD`,
`EVAL_MIN_TOOLS`, `EVAL_MIN_RETRIEVAL` and `EVAL_MIN_FIELDS` (for tasks), each between 0 and 1.

### Formatting

One Prettier, installed at the root and configured in `.prettierrc.json`, formats the server, the web app, the
docs and the config files the same way. `npm run format` fixes everything; CI fails on unformatted code.

For AI coding assistants, `CLAUDE.md` gives the repo's conventions, including running `npm run format`,
`npm run typecheck` and `npm test` after every change. Claude Code reads it automatically, and the hook in
`.claude/settings.json` formats each file as Claude Code edits it.

## API

| Method | Path                    | Body                                                        | Returns                                                                                                              |
| ------ | ----------------------- | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `GET`  | `/health`               |                                                             | `{ status, domains, uptime }`                                                                                        |
| `GET`  | `/api/domains`          |                                                             | `{ default, domains: [{ id, name, title, pattern, examples, tasks }] }`: the domains this server hosts, for the tour |
| `GET`  | `/api/config`           |                                                             | The domain's `title`, `subtitle`, `placeholder` and `examples`, plus `defaultModel` and `models`                     |
| `GET`  | `/api/models`           |                                                             | `{ default, models }`                                                                                                |
| `POST` | `/api/ask`              | `{ question, model?, history? }`                            | `{ answer, model, toolCalls, iterations, stopReason, usage, guard, retrieved, signature, feedback?, latencyMs }`     |
| `POST` | `/api/feedback`         | `{ question, answer, model, refs, token, score, comment? }` | `{ ok }`. `refs` and `token` come from the answer's `feedback`, and `score` is 1 or 0.                               |
| `POST` | `/api/ask/stream`       | `{ question, model?, history? }`                            | Server-sent events as the agent works, then `done` with the same result as `/api/ask`                                |
| `POST` | `/api/actions`          | `{ action, approve, turn? }`                                | Approves or cancels a proposed action. `{ status: "done", message, result, turn? }` or `{ status: "cancelled" }`     |
| `POST` | `/api/tasks/:id/stream` | `{ input, model? }`                                         | Server-sent events (`step`, `tool_start`, `tool_end`), then `done` with the same result as `/api/tasks/:id`          |
| `POST` | `/api/tasks/:id`        | `{ input, model? }`                                         | `{ output, model, stopReason, issues, toolCalls, iterations, usage, latencyMs }`                                     |

**Stream events**, in order:

- `start` names the model.
- Each step sends `step`, then any of:
  - `text`: part of the reply
  - `text_discard`: the text so far was only a lead-in to tool calls, so drop it
  - `tool_start`: name, label and arguments
  - `tool_end`: time taken and any error
  - `action`: the model proposed an action, which waits for approval
- `blocked` comes if the guard stops the question.
- It ends with `done` or `error`.

A comment line is sent every 15 seconds so proxies don't close the connection. Closing the connection stops
the agent, so an abandoned question stops costing money.

**Rules:**

- Every route takes an optional `?domain=<id>`, which matters only on a server hosting several domains. An unknown
  id gets `404` with code `unknown_domain`.
- `question` is 2 to 500 characters. `history` is the earlier turns, oldest first, each
  `{ question, answer, signature }` as the API returned them. Turns without a valid signature are ignored.
- `model` must be one the API allows (`/api/models`).
- Questions are rate limited per IP.
- `stopReason` is `answered`, `off_topic`, `token_limit`, `max_iterations`, `timeout` or `cancelled`.
- Errors are `{ error, code }`, with codes `invalid_request`, `model_not_allowed`, `rate_limited`, `busy`,
  `daily_budget_reached`, `daily_limit_reached`, `invalid_feedback`, `feedback_off`, `unknown_task`,
  `unauthorized` (with `AUTH=jwt`, a missing or invalid token), and for actions `invalid` (not one this server
  proposed), `not_yours` (proposed for someone else), `expired` and `already_decided`,
  `upstream_error` (the model provider failed) and `internal_error`.

## Commands

Run from the project root.

| Command                                            | What it does                                                                          |
| -------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `npm run install:all`                              | Installs the server's and client's packages                                           |
| `npm run server`                                   | Starts the API, reloading on code changes. A change to a `.env` file needs a restart. |
| `npm run client`                                   | Starts the web app                                                                    |
| `npm run ask -- "…" [--model <slug>]`              | Asks one question from the terminal                                                   |
| `npm run rag:index`                                | Builds the domain's document index for RAG                                            |
| `npm run typecheck`                                | Type-checks the server and client                                                     |
| `npm test`                                         | Runs the tests (no network or keys needed)                                            |
| `npm run format`                                   | Formats every file with Prettier. `npm run format:check` only reports.                |
| `npm run eval:sync`                                | Builds the domain's eval dataset in LangSmith                                         |
| `npm run eval:report`                              | Builds the model comparison report from the saved eval results                        |
| `npm run eval [-- <model> …]`                      | Runs the evals                                                                        |
| `npm run build`                                    | Builds the web app for production                                                     |
| `docker compose -f deploy/compose.yaml up --build` | Runs the deployable image locally                                                     |

## Project layout

```
server/
  .env.example             core settings
  src/
    core/                  reusable; knows nothing about any domain
      agent.ts             tool-calling loop: limits, streaming events, guard, tracing
      guard.ts             topic guard
      conversation.ts      follow-ups: signing earlier answers, trimming history
      feedback.ts          user feedback: signed tokens, sending it to the tracers and FEEDBACK_LOG
      actions.ts           actions that need approval: signed proposals, decisions, the audit log
      task.ts              tasks: one input, a typed result checked against a schema
      handover.ts          handing over to a person: the tool, its approval card and prompt rules
      toolset.ts           a domain's tools plus the ones the core adds (document search, handover)
      http.ts              fetchJson() for outside APIs: timeouts, retries, caching
      redact.ts            masking personal details in traces and logs
      auth.ts              signing in: checking tokens, the demo user, roles, currentUser()
      domain.ts            the Domain contract
      tool.ts              defineTool()
      providers.ts         model providers and "provider:model" references
      llm.ts               one OpenAI SDK client per provider, wrapped by the tracer
      tracing.ts           picks the tracer(s) from TRACING
      tracers/             the Tracer interface, LangSmith, OpenTelemetry (OTLP)
      config.ts            core settings, model defaults and limits
      dates.ts             date helpers
      rag/                 RAG: chunking, embeddings, index store, hybrid search, the search tool
      api/                 Express app and routes
      evals/               dataset sync, experiment runner, graders, saved results, the model comparison report
    domains/
      index.ts             registry; loads the chosen domain and its .env
      gym/                 class bookings on SQLite: read-only queries, approved writes in a transaction
      themeparkatlas/      ThemePark Atlas, on its public API
      shop/                a made-up shop: the smallest domain to copy, with a handover to a person
      funds/               regulated: fund facts, calculator tools, compliance rules
      helpdesk/            internal: policies, the signed-in user's own data, an action that needs approval
      claims/              an insurer's claims team: a chat, plus a task that triages emails
      scheduling/          a roofing firm: the live Open-Meteo forecast against safe working limits
      salesinsights/       talk to your data: a structured query tool over a dataset
    server.ts              starts the API for the chosen domain
    cli.ts                 npm run ask
  test/                    tests, with a fake model server (helpers.ts)
.github/workflows/ci.yml   formatting, tests, build, Docker build, and evals on pull requests
.claude/                   Claude Code settings: a hook that formats each edited file
CLAUDE.md                  conventions for AI coding assistants working on the repo
.prettierrc.json           Prettier settings for the whole repo
deploy/                    Compose file and per-platform deployment notes
Dockerfile                 one image: the API serving the built web app
client/
  src/
    App.tsx                question box, model picker, live tool steps, streamed answers, action cards
    Workings.tsx           "How it worked": each answer's steps, tool calls and results, tokens and cost
    Tour.tsx               the demo's start page: a card per example, with things to try
    Task.tsx               a task: input box, run, the typed result
    api.ts                 API client, including the event-stream reader
```
