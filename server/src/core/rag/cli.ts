// Builds the chosen domain's document index for RAG.
//   npm run rag:index              (DOMAIN from .env, default shop)
import { loadDomain } from "../../domains/index.js";
import { config } from "../config.js";
import { buildIndex } from "./build.js";

const domain = await loadDomain();
if (!domain.rag) {
  console.log(`Domain "${domain.id}" has no documents, so there's nothing to index.`);
  process.exit(0);
}
try {
  console.log(`Indexing documents for "${domain.id}" with ${config.embeddingModel()}…`);
  const s = await buildIndex(domain.rag);
  console.log(
    `${s.documents} documents → ${s.chunks} chunks (${s.embedded} embedded, ${s.reused} unchanged)\n` +
      `Wrote ${s.file} (${(s.bytes / 1024).toFixed(0)} KB)`,
  );
} finally {
  await domain.close?.();
}
