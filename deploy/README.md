# Deploying

The `Dockerfile` at the root builds **one image with the API and the web app**, served from the same address, so
there's no CORS or API URL to set up. Any platform that runs containers can run it. This folder holds the rest:
a Compose file for running the image locally, and short notes for each platform.

## What every deployment needs

| Setting                                                       | Value                                                                                                                                                                                                                                                              |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `OPENROUTER_API_KEY`                                          | A key for this deployment only, with a credit limit, and auto top-up off. Store it as a secret, not a plain variable.                                                                                                                                              |
| `DOMAINS`                                                     | The domains to show, e.g. `shop,funds,helpdesk,salesinsights,claims,scheduling,gym,themeparkatlas`. Every example domain runs with only an OpenRouter key.                                                                                                         |
| `TRUST_PROXY`                                                 | `1` on any platform with a proxy in front, which is nearly all of them. Without it the rate limit sees one IP for everybody.                                                                                                                                       |
| `DAILY_BUDGET_USD`                                            | A daily spending limit, e.g. `1`. Once reached, the demo politely pauses until midnight UTC.                                                                                                                                                                       |
| `ASK_RATE_LIMIT`                                              | Questions per visitor per 15 minutes, default 20                                                                                                                                                                                                                   |
| `CONVERSATION_SECRET`                                         | A long random string, if you run more than one instance, so follow-ups work whichever instance answers. Store it as a secret.                                                                                                                                      |
| `LANGSMITH_TRACING`, `LANGSMITH_API_KEY`, `LANGSMITH_PROJECT` | Optional, for traces in LangSmith. Or set `TRACING=otel` and the `OTEL_EXPORTER_OTLP_*` settings for any OpenTelemetry backend. Personal details are masked in traces by default (`TRACE_REDACT`); `TRACE_CONTENT=false` keeps visitors' questions out altogether. |
| Port                                                          | `4100`. The image reads `PORT` if a platform sets its own.                                                                                                                                                                                                         |
| `VITE_SITE_URL`                                               | The demo's public address, e.g. `https://demo.example.com`, used when the web app is built, so link previews in Slack, Teams or LinkedIn show its image.                                                                                                           |
| Health check                                                  | `GET /health`                                                                                                                                                                                                                                                      |

Other settings (models, guard, providers) are the same as in `server/.env.example`.

**Document indexes** aren't in the image, because they can hold copies of private data. The server builds any
missing index when it starts, which takes a few seconds and a fraction of a cent for the example domains. On a
platform that scales to zero, that happens on each cold start. To avoid it, run
`DOMAIN=<id> npm run rag:index` for each domain before building, and remove the `**/rag-index.json` line from
`.dockerignore`. Only do that when the documents aren't private.

## Run the image locally

```bash
docker compose -f deploy/compose.yaml up --build    # uses server/.env for secrets
```

Then open <http://localhost:4100>. Or without Compose:

```bash
docker build -t ai-feature-starter .
docker run -p 4100:4100 --env-file server/.env -e DOMAINS=shop,funds ai-feature-starter
```

## Azure Container Apps

From the repo root, this builds the image in Azure from the `Dockerfile` and deploys it. It creates the resource
group, registry and environment if they don't exist.

```bash
az containerapp up --name ai-feature-starter --resource-group ai-demo --location uksouth \
  --source . --ingress external --target-port 4100 \
  --env-vars DOMAINS=shop,funds,helpdesk,salesinsights,claims,scheduling,gym,themeparkatlas
az containerapp secret set --name ai-feature-starter --resource-group ai-demo \
  --secrets openrouter-key=<your key>
az containerapp update --name ai-feature-starter --resource-group ai-demo \
  --set-env-vars OPENROUTER_API_KEY=secretref:openrouter-key
```

## AWS

AWS App Runner is closed to new customers, and AWS recommends **Amazon ECS Express Mode** instead. It sets up the
cluster, load balancer and scaling for one container.

1. Build the image and push it to Amazon ECR (`docker build`, `docker tag`, `docker push`).
2. Create an ECS Express Mode service from that image, with container port `4100` and health check path `/health`.
3. Put `OPENROUTER_API_KEY` in AWS Secrets Manager and add it to the service as a secret environment variable.
   Add `DOMAINS` as a plain one.

Fargate, which Express Mode runs on, doesn't scale to zero, so there's a monthly cost even when nobody uses it.

## Google Cloud Run

```bash
printf '%s' '<your key>' | gcloud secrets create openrouter-key --data-file=-
gcloud run deploy ai-feature-starter --source . --region europe-west2 --port 4100 --allow-unauthenticated \
  --set-env-vars DOMAINS=shop,funds,helpdesk,salesinsights,claims,scheduling,gym,themeparkatlas \
  --set-secrets OPENROUTER_API_KEY=openrouter-key:latest
```

Cloud Run builds from the `Dockerfile` and scales to zero, so a quiet demo costs next to nothing.

## Railway, Render or Fly.io

Each finds the `Dockerfile` at the root and builds it. Create a service from the repository, set the variables
above in its dashboard, and point its health check at `/health`. Fly.io: run `fly launch` and set the internal
port to `4100`.

## The web app and API on separate hosts

To host the web app on a static host such as Netlify and the API elsewhere:

- **Web app:** base directory `client`, build command `npm run build`, publish directory `client/dist`. Set
  `VITE_API_URL` to the API's address when building (without it, the app calls the API on its own address). `client/public/_headers` keeps it out of search results on
  Netlify.
- **API:** the same image (it serves the API even if nobody uses its copy of the web app), or
  `npm run install:all && npm start`. Set `CORS_ORIGINS` to the web app's address.

## Before sharing the link

- Ask a question in each domain, and try an off-topic one to see the guard block it.
- Check the OpenRouter key's credit limit, `DAILY_BUDGET_USD` and the rate limit, and that `TRUST_PROXY` is set.
- Run `curl -I <address>` and check for `X-Robots-Tag: noindex, nofollow`.
