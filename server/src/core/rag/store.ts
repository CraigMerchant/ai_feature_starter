import { existsSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { decodeVector, embed } from "./embed.js";
import type { Chunk } from "./types.js";

export interface IndexFile {
  version: 1;
  model: string;
  dimensions: number;
  builtAt: string;
  chunks: (Chunk & { vector: string })[];
}

export interface Hit {
  chunk: Chunk;
  score: number;
  /** Rank in each kind of search, 1 = best, null = not in its top results. */
  vectorRank: number | null;
  keywordRank: number | null;
}

const STOPWORDS = new Set(
  "a an and are as at be but by can do does for from has have how i if in into is it its me my of on or our so than that the their them then there these they this to was we were what when where which who why will with you your".split(
    " ",
  ),
);

/** Lower-case words without accents or punctuation, minus common words. */
export function tokenize(text: string): string[] {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1 && !STOPWORDS.has(w));
}

const CANDIDATES = 50; // how deep each search looks before the two are combined
const RRF_K = 60; // standard reciprocal rank fusion constant

/**
 * The chunks of one index, held in memory. It loads the index file on first
 * use and again whenever the file changes, so re-indexing needs no restart.
 *
 * Search is hybrid: cosine similarity on embeddings finds matches by meaning,
 * and BM25 finds exact words (names, codes) that embeddings can miss. The two
 * rankings are combined with reciprocal rank fusion.
 */
export class RagStore {
  private loadedMtime = 0;
  private chunks: Chunk[] = [];
  private vectors: Float32Array[] = [];
  private terms: Map<string, number>[] = [];
  private lengths: number[] = [];
  private docFreq = new Map<string, number>();
  private avgLength = 0;

  constructor(private readonly file: URL) {}

  get path() {
    return fileURLToPath(this.file);
  }

  private load() {
    if (!existsSync(this.path)) {
      throw new Error(`No document index yet. Run: npm run rag:index (it builds ${this.path})`);
    }
    const mtime = statSync(this.path).mtimeMs;
    if (mtime === this.loadedMtime) return;
    const index = JSON.parse(readFileSync(this.path, "utf8")) as IndexFile;
    this.chunks = index.chunks.map(({ vector: _v, ...c }) => c);
    this.vectors = index.chunks.map((c) => decodeVector(c.vector));
    this.terms = this.chunks.map((c) => {
      const counts = new Map<string, number>();
      for (const t of tokenize(c.text)) counts.set(t, (counts.get(t) ?? 0) + 1);
      return counts;
    });
    this.lengths = this.terms.map((m) => [...m.values()].reduce((a, b) => a + b, 0));
    this.avgLength = this.lengths.reduce((a, b) => a + b, 0) / (this.lengths.length || 1);
    this.docFreq = new Map();
    for (const m of this.terms) for (const t of m.keys()) this.docFreq.set(t, (this.docFreq.get(t) ?? 0) + 1);
    this.loadedMtime = mtime;
    console.log(`[rag] loaded ${this.chunks.length} chunks from ${this.path}`);
  }

  get size() {
    this.load();
    return this.chunks.length;
  }

  private keywordRanking(query: string): number[] {
    const words = [...new Set(tokenize(query))];
    const n = this.chunks.length;
    const scores: [number, number][] = [];
    for (let i = 0; i < n; i++) {
      let score = 0;
      for (const w of words) {
        const tf = this.terms[i].get(w);
        if (!tf) continue;
        const df = this.docFreq.get(w) ?? 0;
        const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
        score += (idf * tf * 2.2) / (tf + 1.2 * (0.25 + (0.75 * this.lengths[i]) / this.avgLength));
      }
      if (score > 0) scores.push([i, score]);
    }
    return scores
      .sort((a, b) => b[1] - a[1])
      .slice(0, CANDIDATES)
      .map(([i]) => i);
  }

  private vectorRanking(q: Float32Array): number[] {
    const scores = this.vectors.map((v, i) => {
      let dot = 0;
      for (let d = 0; d < v.length; d++) dot += v[d] * q[d];
      return [i, dot] as [number, number];
    });
    return scores
      .sort((a, b) => b[1] - a[1])
      .slice(0, CANDIDATES)
      .map(([i]) => i);
  }

  async search(query: string, k: number): Promise<Hit[]> {
    this.load();
    if (!this.chunks.length) return [];
    const [q] = await embed([query]);
    const byVector = this.vectorRanking(q);
    const byKeyword = this.keywordRanking(query);
    const fused = new Map<number, Hit>();
    const add = (ranking: number[], kind: "vectorRank" | "keywordRank") =>
      ranking.forEach((i, r) => {
        const hit = fused.get(i) ?? { chunk: this.chunks[i], score: 0, vectorRank: null, keywordRank: null };
        hit.score += 1 / (RRF_K + r + 1);
        hit[kind] = r + 1;
        fused.set(i, hit);
      });
    add(byVector, "vectorRank");
    add(byKeyword, "keywordRank");
    return [...fused.values()].sort((a, b) => b.score - a.score).slice(0, k);
  }
}
