import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { buildReport, renderHtml, renderMarkdown } = await import("../src/core/evals/report.js");
type RunResults = import("../src/core/evals/results.js").RunResults;

const run = (model: string, at: string, scores: number[], cost: number, dataset = "shop-evals"): RunResults => ({
  domain: "shop",
  dataset,
  model,
  experiment: `${dataset}-${model}`,
  at,
  cases: scores.map((s, i) => ({
    caseId: `case-${i}`,
    scores: { correctness: s, finished: 1 },
    comments: (s ? {} : { correctness: "Missed <it>" }) as Record<string, string>,
    costUsd: cost,
    latencyMs: 1000 + i * 1000,
  })),
});

describe("model comparison report", () => {
  const results = [
    run("big/model", "2026-12-01T10:00:00Z", [1, 1, 1, 1], 0.01),
    run("cheap/model", "2026-12-01T10:00:00Z", [1, 1, 1, 0.8], 0.001),
    run("bad/model", "2026-12-01T10:00:00Z", [1, 0, 0, 0], 0.0005),
    // An older run of the cheap model, which the report must ignore.
    run("cheap/model", "2026-11-01T10:00:00Z", [0, 0, 0, 0], 0.001),
  ];
  const report = buildReport(results);
  const [shop] = report.datasets;

  it("uses each model's latest run, and ranks them by score", () => {
    assert.deepEqual(
      shop.models.map((m) => m.model),
      ["big/model", "cheap/model", "bad/model"],
    );
    assert.equal(shop.models[1].main, 0.95);
  });

  it("picks the cheapest model within 5 points of the best as the best value", () => {
    assert.equal(shop.bestValue, "cheap/model");
  });

  it("works out cost per question and timings", () => {
    const big = shop.models[0];
    assert.equal(big.costPerCase, 0.01);
    assert.equal(big.medianMs, 2000);
    assert.equal(big.p95Ms, 4000);
  });

  it("renders Markdown and HTML, with comments escaped", () => {
    const md = renderMarkdown(report);
    assert.match(md, /cheap\/model ⭐ best value/);
    const html = renderHtml(report);
    assert.ok(html.startsWith("<!DOCTYPE html>"));
    assert.ok(html.includes("Missed &#60;it&#62;"), "comments are escaped");
    assert.ok(!html.includes("<it>"));
  });

  it("averages models across datasets only when they ran on all of them", () => {
    const two = buildReport([...results, run("big/model", "2026-12-01T10:00:00Z", [1], 0.01, "funds-evals")]);
    assert.deepEqual(
      two.overall.map((m) => m.model),
      ["big/model"],
    );
  });
});
