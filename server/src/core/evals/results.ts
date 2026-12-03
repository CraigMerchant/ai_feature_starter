import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

// Saved eval results: one JSON file per dataset and model per run, in
// eval-results/ (EVAL_RESULTS_DIR). The report (report.ts) reads them, so it
// works without calling LangSmith, and CI can pass them between jobs.

export const resultsDir = () => resolve(process.env.EVAL_RESULTS_DIR?.trim() || "eval-results");

export interface CaseResult {
  caseId: string;
  /** Every numeric score for the case, by evaluator key. */
  scores: Record<string, number>;
  /** Evaluators' comments, for the cases that failed. */
  comments: Record<string, string>;
  costUsd: number | null;
  latencyMs: number | null;
  error?: string;
}

export interface RunResults {
  domain: string;
  dataset: string;
  model: string;
  experiment: string;
  at: string;
  cases: CaseResult[];
}

interface Row {
  run: { outputs?: Record<string, unknown>; error?: string };
  example: { outputs?: Record<string, unknown> };
  evaluationResults: { results: { key: string; score?: number | boolean | null; comment?: string }[] };
}

/** Reduces LangSmith's result rows to what the report needs, and saves them. Returns the file's path. */
export async function saveResults(r: {
  domain: string;
  dataset: string;
  model: string;
  experiment: string;
  rows: Row[];
}): Promise<string> {
  const cases: CaseResult[] = r.rows.map((row) => {
    const scores: Record<string, number> = {};
    const comments: Record<string, string> = {};
    for (const e of row.evaluationResults.results) {
      if (typeof e.score === "number") scores[e.key] = e.score;
      if (typeof e.score === "boolean") scores[e.key] = e.score ? 1 : 0;
      if (e.comment && scores[e.key] === 0) comments[e.key] = e.comment.slice(0, 300);
    }
    const out = row.run.outputs ?? {};
    const usage = out.usage as { costUsd?: number | null } | undefined;
    return {
      caseId: String(row.example.outputs?.caseId ?? "?"),
      scores,
      comments,
      costUsd: typeof usage?.costUsd === "number" ? usage.costUsd : null,
      latencyMs: typeof out.latencyMs === "number" ? out.latencyMs : null,
      ...(row.run.error && { error: String(row.run.error).slice(0, 300) }),
    };
  });
  const at = new Date().toISOString();
  const results: RunResults = {
    domain: r.domain,
    dataset: r.dataset,
    model: r.model,
    experiment: r.experiment,
    at,
    cases,
  };
  const dir = resultsDir();
  await mkdir(dir, { recursive: true });
  const file = join(dir, `${r.dataset}--${r.model.replace(/[^a-z0-9]+/gi, "-")}--${at.replace(/[:.]/g, "-")}.json`);
  await writeFile(file, JSON.stringify(results, null, 2));
  return file;
}

/** Every saved result in a folder (and its subfolders, for CI's downloaded artifacts). */
export async function loadResults(dir = resultsDir()): Promise<RunResults[]> {
  const out: RunResults[] = [];
  const walk = async (d: string) => {
    for (const entry of await readdir(d, { withFileTypes: true }).catch(() => [])) {
      const path = join(d, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.name.endsWith(".json")) {
        const r = JSON.parse(await readFile(path, "utf8")) as RunResults;
        if (r.dataset && r.model && Array.isArray(r.cases)) out.push(r);
      }
    }
  };
  await walk(dir);
  return out;
}
