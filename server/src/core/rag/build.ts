import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "../config.js";
import { chunkDocument } from "./chunk.js";
import { embed, encodeVector } from "./embed.js";
import type { IndexFile } from "./store.js";
import type { RagConfig, RagDocument } from "./types.js";

export interface BuildStats {
  documents: number;
  chunks: number;
  embedded: number;
  reused: number;
  file: string;
  bytes: number;
}

/**
 * Loads every source, chunks the documents, and embeds the chunks, reusing the
 * embedding of any chunk whose text hasn't changed since the last build (as
 * long as the embedding model is the same). Writes the index file.
 */
export async function buildIndex(rag: RagConfig): Promise<BuildStats> {
  const docs: RagDocument[] = (await Promise.all(rag.sources.map((load) => load()))).flat();
  const seen = new Set<string>();
  for (const d of docs) {
    if (seen.has(d.id)) throw new Error(`Two documents have the id "${d.id}"`);
    seen.add(d.id);
  }
  const chunks = docs.filter((d) => d.text?.trim()).flatMap((d) => chunkDocument(d, rag.chunking));

  const model = config.embeddingModel();
  const path = fileURLToPath(rag.indexFile);
  const previous = new Map<string, string>();
  if (existsSync(path)) {
    const old = JSON.parse(readFileSync(path, "utf8")) as IndexFile;
    const dims = config.embeddingDimensions();
    if (old.model === model && (dims == null || old.dimensions === dims)) {
      for (const c of old.chunks) previous.set(c.hash, c.vector);
    }
  }

  const todo = chunks.filter((c) => !previous.has(c.hash));
  const vectors = todo.length ? await embed(todo.map((c) => c.text)) : [];
  todo.forEach((c, i) => previous.set(c.hash, encodeVector(vectors[i])));

  const dimensions =
    vectors[0]?.length ?? (chunks.length ? Buffer.from(previous.get(chunks[0].hash)!, "base64").length / 4 : 0);
  const index: IndexFile = {
    version: 1,
    model,
    dimensions,
    builtAt: new Date().toISOString(),
    chunks: chunks.map((c) => ({ ...c, vector: previous.get(c.hash)! })),
  };
  mkdirSync(dirname(path), { recursive: true });
  const json = JSON.stringify(index);
  writeFileSync(path, json);
  return {
    documents: docs.length,
    chunks: chunks.length,
    embedded: todo.length,
    reused: chunks.length - todo.length,
    file: path,
    bytes: json.length,
  };
}
