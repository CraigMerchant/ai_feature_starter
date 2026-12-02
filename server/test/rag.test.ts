import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { after, describe, it } from "node:test";
import { fakeModel, useFakeModel } from "./helpers.js";

const model = await fakeModel(() => ({ text: "unused" }));
useFakeModel(model.url);
const dir = mkdtempSync(join(tmpdir(), "rag-test-"));
after(() => {
  model.close();
  rmSync(dir, { recursive: true, force: true });
});

const { chunkDocument } = await import("../src/core/rag/chunk.js");
const { buildIndex } = await import("../src/core/rag/build.js");
const { RagStore, tokenize } = await import("../src/core/rag/store.js");
const { markdownFiles } = await import("../src/core/rag/sources.js");
type RagConfig = import("../src/core/rag/types.js").RagConfig;

const docs = markdownFiles(new URL("../src/domains/shop/docs/", import.meta.url));
const rag: RagConfig = {
  sources: [docs],
  indexFile: pathToFileURL(join(dir, "rag-index.json")),
  description: "Shop policies.",
};

describe("RAG", () => {
  it("splits documents along headings, labels each chunk, and keeps chunks under the size limit", () => {
    const text =
      "# Guide\n\n## Part one\n\n" + Array.from({ length: 40 }, (_, i) => `Sentence ${i} about tents.`).join(" ");
    const chunks = chunkDocument({ id: "guide", title: "Guide", text }, { maxChars: 400, overlapChars: 80 });
    assert.ok(chunks.length > 2);
    for (const c of chunks) {
      assert.ok(c.text.startsWith("Guide › Part one\n\n"), "the title isn't repeated as a heading");
      assert.ok(c.text.length <= 400 + 40, `chunk of ${c.text.length} chars`);
    }
  });

  it("ignores common words when tokenizing", () => {
    assert.deepEqual(tokenize("How do I return the Ridgeline tent?"), ["return", "ridgeline", "tent"]);
  });

  it("builds an index, then re-embeds only what changed", async () => {
    const first = await buildIndex(rag);
    assert.equal(first.documents, 3);
    assert.ok(first.chunks > 5);
    assert.equal(first.embedded, first.chunks);
    const second = await buildIndex(rag);
    assert.equal(second.embedded, 0, "unchanged chunks keep their embeddings");
    assert.equal(second.reused, first.chunks);
  });

  it("finds the right document by meaning and by keyword", async () => {
    const store = new RagStore(rag.indexFile);
    const returns = await store.search("Can I return a tent I pitched?", 3);
    assert.equal(returns[0].chunk.docId, "returns");
    // Both the delivery and returns policies have a "Gas canisters" section; this asks about sending them.
    const gas = await store.search("Can you send gas canisters outside the UK?", 3);
    assert.equal(gas[0].chunk.docId, "delivery");
    assert.ok(gas[0].keywordRank != null && gas[0].vectorRank != null, "both searches contribute");
  });

  it("explains how to build a missing index", async () => {
    const missing = new RagStore(pathToFileURL(join(dir, "missing.json")));
    await assert.rejects(missing.search("anything", 3), /npm run rag:index/);
  });
});
