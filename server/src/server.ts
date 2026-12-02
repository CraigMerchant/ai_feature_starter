import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createAgent } from "./core/agent.js";
import { createApp } from "./core/api/app.js";
import { config } from "./core/config.js";
import type { Domain } from "./core/domain.js";
import { buildIndex } from "./core/rag/build.js";
import { flushTraces } from "./core/tracing.js";
import { loadDomain } from "./domains/index.js";

// One domain (DOMAIN), or several for a demo (DOMAINS=a,b,c; requests pick one with ?domain=).
const domains: Domain[] = [];
for (const id of config.domains()) domains.push(await loadDomain(id));

// A fresh deployment has no document indexes (they aren't committed), so build
// any that are missing. It only costs a few embedding calls for small domains.
if (config.ragIndexOnStart()) {
  for (const d of domains) {
    if (!d.rag || existsSync(fileURLToPath(d.rag.indexFile))) continue;
    try {
      console.log(`[rag] building the "${d.id}" document index…`);
      const s = await buildIndex(d.rag);
      console.log(`[rag] ${d.id}: ${s.documents} documents, ${s.chunks} chunks`);
    } catch (err) {
      console.warn(
        `[rag] couldn't build the "${d.id}" index; its document search won't work: ${err instanceof Error ? err.message : err}`,
      );
    }
  }
}
const app = createApp(domains.map((domain) => ({ domain, ask: createAgent(domain) })));

const server = app.listen(config.port, () => {
  const names = domains.map((d) => `"${d.id}"`).join(", ");
  console.log(
    `API for ${domains.length === 1 ? `domain ${names}` : `domains ${names}`} listening on http://localhost:${config.port}`,
  );
  console.log(`Models: ${config.allowedModels().join(", ")}`);
  if (config.webDir()) console.log(`Serving the web app from ${config.webDir()}`);
});

// Finish in-flight requests and send pending traces before exiting.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.close(async () => {
      await flushTraces();
      for (const d of domains) await d.close?.();
      process.exit(0);
    });
  });
}
