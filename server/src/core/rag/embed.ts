import { config } from "../config.js";
import { resolveModel } from "../llm.js";

const BATCH = 64;

/** Embeds texts with the configured embedding model, in batches. Vectors come back normalised to length 1. */
export async function embed(texts: string[]): Promise<Float32Array[]> {
  const { client, model, provider } = resolveModel(config.embeddingModel());
  const dimensions = config.embeddingDimensions();
  const out: Float32Array[] = [];
  for (let i = 0; i < texts.length; i += BATCH) {
    const res = await client.embeddings.create({
      model,
      input: texts.slice(i, i + BATCH),
      encoding_format: "float",
      ...(dimensions && { dimensions }),
    });
    const rows = [...res.data].sort((a, b) => a.index - b.index);
    if (rows.length !== Math.min(BATCH, texts.length - i)) {
      throw new Error(
        `${provider.name} returned ${rows.length} embeddings for ${Math.min(BATCH, texts.length - i)} texts`,
      );
    }
    for (const row of rows) out.push(normalise(Float32Array.from(row.embedding as number[])));
  }
  return out;
}

export function normalise(v: Float32Array): Float32Array {
  let norm = 0;
  for (const x of v) norm += x * x;
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < v.length; i++) v[i] /= norm;
  return v;
}

// Vectors are stored as base64 Float32 data: about a quarter of the size of JSON numbers.
export const encodeVector = (v: Float32Array) => Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString("base64");
export const decodeVector = (s: string) => {
  const buf = Buffer.from(s, "base64");
  return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
};
