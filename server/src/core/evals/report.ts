import type { CaseResult, RunResults } from "./results.js";

// The model comparison report: for each dataset, the latest run of each model,
// with its accuracy, cost per question and speed, and which model is the best
// value (the cheapest within 5 points of the most accurate). As a
// self-contained HTML page and as Markdown (for a CI job summary).

/** The scores the report shows, in order, with their column names. */
const COLUMNS = [
  ["correctness", "Correct"],
  ["fields_correct", "Fields right"],
  ["used_expected_tools", "Right tools"],
  ["retrieval_hit", "Found docs"],
  ["guard_correct", "Guard right"],
  ["cites_source", "Cites source"],
  ["valid_output", "Valid result"],
  ["task_checks", "Checks in code"],
  ["finished", "Finished"],
] as const;

export interface ModelSummary {
  model: string;
  experiment: string;
  at: string;
  cases: number;
  /** Average of each score, 0 to 1. */
  scores: Record<string, number>;
  /** The score the report ranks by: fields right for a task, correct for a chat. */
  main: number;
  costPerCase: number | null;
  totalCost: number | null;
  medianMs: number | null;
  p95Ms: number | null;
  /** Cases that errored, didn't finish or gave no valid result. */
  failed: number;
}

export interface DatasetSummary {
  dataset: string;
  domain: string;
  kind: "chat" | "task";
  columns: (readonly [string, string])[];
  models: ModelSummary[];
  bestValue: string | null;
  /** caseId -> model -> the case's result, for the breakdown. */
  cases: Map<string, Map<string, CaseResult>>;
}

export interface Report {
  generatedAt: string;
  datasets: DatasetSummary[];
  /** Models run on every dataset in the report, averaged across them. */
  overall: { model: string; datasets: number; main: number; costPerCase: number | null; medianMs: number | null }[];
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const percentile = (xs: number[], p: number) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
};

function summariseModel(r: RunResults, mainKey: string): ModelSummary {
  const scores: Record<string, number> = {};
  for (const [key] of COLUMNS) {
    const xs = r.cases.map((c) => c.scores[key]).filter((x): x is number => typeof x === "number");
    if (xs.length) scores[key] = mean(xs)!;
  }
  const costs = r.cases.map((c) => c.costUsd).filter((x): x is number => typeof x === "number");
  const times = r.cases.map((c) => c.latencyMs).filter((x): x is number => typeof x === "number");
  return {
    model: r.model,
    experiment: r.experiment,
    at: r.at,
    cases: r.cases.length,
    scores,
    main: scores[mainKey] ?? 0,
    costPerCase: mean(costs),
    totalCost: costs.length ? costs.reduce((a, b) => a + b, 0) : null,
    medianMs: percentile(times, 50),
    p95Ms: percentile(times, 95),
    failed: r.cases.filter((c) => c.error || c.scores.finished === 0 || c.scores.valid_output === 0).length,
  };
}

/** Builds the report from saved results, using the latest run of each model on each dataset. */
export function buildReport(all: RunResults[], now = new Date()): Report {
  const latest = new Map<string, RunResults>();
  for (const r of all) {
    const key = `${r.dataset}\u0000${r.model}`;
    if (!latest.has(key) || latest.get(key)!.at < r.at) latest.set(key, r);
  }
  const byDataset = new Map<string, RunResults[]>();
  for (const r of latest.values()) byDataset.set(r.dataset, [...(byDataset.get(r.dataset) ?? []), r]);

  const datasets: DatasetSummary[] = [...byDataset.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([dataset, runs]) => {
      const kind = runs.some((r) => r.cases.some((c) => "fields_correct" in c.scores)) ? "task" : "chat";
      const mainKey = kind === "task" ? "fields_correct" : "correctness";
      const models = runs
        .map((r) => summariseModel(r, mainKey))
        .sort((a, b) => b.main - a.main || (a.costPerCase ?? Infinity) - (b.costPerCase ?? Infinity));
      const top = Math.max(...models.map((m) => m.main));
      const contenders = models.filter((m) => m.main >= top - 0.05);
      const bestValue =
        models.length > 1
          ? [...contenders].sort(
              (a, b) => (a.costPerCase ?? Infinity) - (b.costPerCase ?? Infinity) || b.main - a.main,
            )[0].model
          : null;
      const cases = new Map<string, Map<string, CaseResult>>();
      for (const r of runs)
        for (const c of r.cases) cases.set(c.caseId, (cases.get(c.caseId) ?? new Map()).set(r.model, c));
      const columns = COLUMNS.filter(([key]) => models.some((m) => key in m.scores)).map(
        // On a task, "correctness" is the judge's check of free text, such as a draft reply.
        ([key, label]) =>
          kind === "task" && key === "correctness" ? ([key, "Judge's check"] as const) : ([key, label] as const),
      );
      return { dataset, domain: runs[0].domain, kind, columns, models, bestValue, cases };
    });

  const modelNames = [...new Set([...latest.values()].map((r) => r.model))];
  const overall = modelNames
    .map((model) => {
      const mine = datasets.flatMap((d) => d.models.filter((m) => m.model === model));
      const costs = mine.map((m) => m.costPerCase).filter((x): x is number => x !== null);
      const times = mine.map((m) => m.medianMs).filter((x): x is number => x !== null);
      return {
        model,
        datasets: mine.length,
        main: mean(mine.map((m) => m.main)) ?? 0,
        costPerCase: mean(costs),
        medianMs: percentile(times, 50),
      };
    })
    .filter((m) => m.datasets === datasets.length)
    .sort((a, b) => b.main - a.main);

  return { generatedAt: now.toISOString(), datasets, overall };
}

// --- Formatting ---

const pct = (x: number | undefined) => (x === undefined ? "–" : `${Math.round(x * 100)}%`);
const usd = (x: number | null) => (x === null ? "–" : x < 0.01 ? `$${x.toFixed(5)}` : `$${x.toFixed(3)}`);
const secs = (ms: number | null) => (ms === null ? "–" : `${(ms / 1000).toFixed(1)}s`);
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const shortName = (model: string) =>
  model
    .replace(/^[a-z]+:/, "")
    .split("/")
    .pop()!;

/** The report as Markdown, e.g. for a GitHub Actions job summary. */
export function renderMarkdown(report: Report): string {
  const lines = ["# Model comparison", ""];
  if (report.overall.length > 1) {
    lines.push(
      "**Across every dataset**",
      "",
      "| Model | Score | Cost per question | Typical time |",
      "| --- | --: | --: | --: |",
    );
    for (const m of report.overall)
      lines.push(`| ${m.model} | ${pct(m.main)} | ${usd(m.costPerCase)} | ${secs(m.medianMs)} |`);
    lines.push("");
  }
  for (const d of report.datasets) {
    lines.push(`## ${d.dataset} (${d.domain}${d.kind === "task" ? ", task" : ""})`, "");
    lines.push(
      `| Model | ${d.columns.map(([, label]) => label).join(" | ")} | Cost per question | Median time | Failed |`,
    );
    lines.push(`| --- | ${d.columns.map(() => "--:").join(" | ")} | --: | --: | --: |`);
    for (const m of d.models) {
      const name = m.model === d.bestValue ? `${m.model} ⭐ best value` : m.model;
      lines.push(
        `| ${name} | ${d.columns.map(([key]) => pct(m.scores[key])).join(" | ")} | ${usd(m.costPerCase)} | ${secs(m.medianMs)} | ${m.failed}/${m.cases} |`,
      );
    }
    lines.push("");
  }
  lines.push(`_Generated ${report.generatedAt}. Best value: the cheapest model within 5 points of the most accurate._`);
  return lines.join("\n");
}

/** Score against cost, one point per model. The best-value model is the one coloured point. */
function chart(d: DatasetSummary): string {
  const points = d.models.filter((m) => m.costPerCase !== null);
  if (points.length < 2) return "";
  const W = 720,
    H = 260,
    left = 52,
    right = 230,
    top = 16,
    bottom = 40;
  const maxCost = Math.max(...points.map((m) => m.costPerCase!)) * 1.1 || 1;
  const minScore = Math.max(0, Math.floor(Math.min(...points.map((m) => m.main)) * 10) / 10 - 0.1);
  const x = (c: number) => left + (c / maxCost) * (W - left - right);
  const y = (s: number) => top + (1 - (s - minScore) / (1 - minScore)) * (H - top - bottom);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => minScore + t * (1 - minScore));
  const grid = ticks
    .map(
      (t) =>
        `<line class="grid" x1="${left}" x2="${W - right}" y1="${y(t)}" y2="${y(t)}"/><text class="tick" x="${left - 6}" y="${y(t) + 4}" text-anchor="end">${Math.round(t * 100)}%</text>`,
    )
    .join("");
  const costTicks = [0, 0.5, 1].map((t) => t * maxCost);
  const xAxis = costTicks
    .map((c) => `<text class="tick" x="${x(c)}" y="${H - bottom + 16}" text-anchor="middle">${usd(c)}</text>`)
    .join("");
  // Labels sit in a column to the right, spaced so they never overlap, each joined to its point by a thin line.
  const labelX = W - right + 24;
  const placed: { m: ModelSummary; px: number; py: number; ly: number }[] = [];
  for (const m of [...points].sort((a, b) => y(a.main) - y(b.main))) {
    const py = y(m.main);
    const ly = Math.max(py, (placed.at(-1)?.ly ?? -Infinity) + 18);
    placed.push({ m, px: x(m.costPerCase!), py, ly });
  }
  const overflow = Math.max(0, (placed.at(-1)?.ly ?? 0) - (H - bottom));
  for (const p of placed) p.ly -= overflow;
  const marks = placed
    .map(({ m, px, py, ly }) => {
      const best = m.model === d.bestValue;
      return `<g class="point${best ? " best" : ""}" tabindex="0">
        <title>${esc(m.model)}: ${pct(m.main)} at ${usd(m.costPerCase)} per question, ${secs(m.medianMs)} median</title>
        <polyline class="leader" points="${px + 7},${py} ${labelX - 14},${ly} ${labelX - 4},${ly}"/>
        <circle cx="${px}" cy="${py}" r="${best ? 6 : 5}"/>
        <text class="label" x="${labelX}" y="${ly + 4}">${esc(shortName(m.model))}${best ? " · best value" : ""}</text>
      </g>`;
    })
    .join("");
  return `<figure class="chart">
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(d.models.find((m) => m.model === d.bestValue) ? `Score against cost; best value ${d.bestValue}` : "Score against cost")}">
      ${grid}${xAxis}
      <line class="axis" x1="${left}" x2="${W - right}" y1="${H - bottom}" y2="${H - bottom}"/>
      <text class="axis-title" x="${(left + W - right) / 2}" y="${H - 6}" text-anchor="middle">Cost per question →</text>
      ${marks}
    </svg>
    <figcaption>${d.kind === "task" ? "Fields right" : "Correct"} against cost per question. Up and to the left is better.</figcaption>
  </figure>`;
}

function datasetSection(d: DatasetSummary): string {
  const head = `<tr><th>Model</th>${d.columns.map(([, l]) => `<th class="num">${l}</th>`).join("")}<th class="num">Cost per question</th><th class="num">Median time</th><th class="num">Slowest (p95)</th><th class="num">Failed</th></tr>`;
  const rows = d.models
    .map(
      (m) => `<tr${m.model === d.bestValue ? ' class="best-row"' : ""}>
        <td><span class="model">${esc(m.model)}</span>${m.model === d.bestValue ? ' <span class="badge">★ Best value</span>' : ""}<div class="sub">${esc(m.experiment)}</div></td>
        ${d.columns.map(([key]) => `<td class="num">${m.scores[key] === undefined ? "–" : `<span class="score">${pct(m.scores[key])}</span><span class="meter"><span style="width:${Math.round(m.scores[key] * 100)}%"></span></span>`}</td>`).join("")}
        <td class="num">${usd(m.costPerCase)}</td><td class="num">${secs(m.medianMs)}</td><td class="num">${secs(m.p95Ms)}</td>
        <td class="num">${m.failed ? `<span class="fail">✕ ${m.failed}</span>` : "0"}/${m.cases}</td>
      </tr>`,
    )
    .join("");
  const mainKey = d.kind === "task" ? "fields_correct" : "correctness";
  const caseRows = [...d.cases.entries()]
    .map(([caseId, byModel]) => {
      const cells = d.models
        .map((m) => {
          const c = byModel.get(m.model);
          if (!c) return "<td>–</td>";
          const score = c.scores[mainKey];
          const why =
            Object.entries(c.comments)
              .map(([k, v]) => `${k}: ${v}`)
              .join("\n") ||
            c.error ||
            "";
          const mark = c.error
            ? '<span class="fail">✕ error</span>'
            : score === undefined
              ? "–"
              : score >= 1
                ? '<span class="pass">✓</span>'
                : score > 0
                  ? `<span class="part">◐ ${pct(score)}</span>`
                  : '<span class="fail">✕</span>';
          return `<td class="num"${why ? ` title="${esc(why)}"` : ""}>${mark}</td>`;
        })
        .join("");
      return `<tr><td>${esc(caseId)}</td>${cells}</tr>`;
    })
    .join("");
  return `<section>
    <h2>${esc(d.dataset)} <span class="sub">${esc(d.domain)}${d.kind === "task" ? " · task" : ""} · ${d.models[0]?.cases ?? 0} cases</span></h2>
    <div class="table-wrap"><table>${head}${rows}</table></div>
    ${chart(d)}
    <details><summary>Case by case</summary>
      <div class="table-wrap"><table><tr><th>Case</th>${d.models.map((m) => `<th class="num">${esc(shortName(m.model))}</th>`).join("")}</tr>${caseRows}</table></div>
      <p class="sub">Hover a result for why it failed. The full traces are in LangSmith, in each experiment.</p>
    </details>
  </section>`;
}

/** The report as one self-contained HTML page. */
export function renderHtml(report: Report): string {
  const overall =
    report.overall.length > 1
      ? `<section><h2>Across every dataset</h2><div class="table-wrap"><table>
          <tr><th>Model</th><th class="num">Average score</th><th class="num">Cost per question</th><th class="num">Typical time</th></tr>
          ${report.overall.map((m) => `<tr><td class="model">${esc(m.model)}</td><td class="num">${pct(m.main)}</td><td class="num">${usd(m.costPerCase)}</td><td class="num">${secs(m.medianMs)}</td></tr>`).join("")}
        </table></div><p class="sub">Models run on all ${report.datasets.length} datasets. The score is "Correct" for chats and "Fields right" for tasks.</p></section>`
      : "";
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Model comparison</title>
<style>
  :root { color-scheme: light; --surface: #ffffff; --page: #f7f7f5; --text: #191919; --muted: #666666; --grid: #e7e7e7;
    --accent: #257de0; --point: #9c9c9c; --good: #0a7d1c; --critical: #dc3c3d; --part: #9a6a00; }
  @media (prefers-color-scheme: dark) { :root { color-scheme: dark; --surface: #1e1e21; --page: #141416; --text: #efefef;
    --muted: #9c9c9c; --grid: #303030; --accent: #338ced; --point: #6b6b70; --good: #0aac23; --critical: #eb6263; --part: #fbb315; } }
  body { margin: 0; background: var(--page); color: var(--text); font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { max-width: 1100px; margin: 0 auto; padding: 32px 20px 64px; }
  h1 { margin: 0 0 4px; font-size: 28px; } h2 { font-size: 19px; margin: 0 0 12px; }
  .sub { color: var(--muted); font-size: 13px; font-weight: 400; }
  section { background: var(--surface); border: 1px solid var(--grid); border-radius: 12px; padding: 20px; margin-top: 20px; }
  .table-wrap { overflow-x: auto; }
  table { border-collapse: collapse; width: 100%; font-variant-numeric: tabular-nums; }
  th, td { padding: 8px 10px; border-bottom: 1px solid var(--grid); text-align: left; vertical-align: top; }
  th { color: var(--muted); font-weight: 500; font-size: 13px; } .num { text-align: right; white-space: nowrap; }
  .model { font-weight: 600; } .badge { color: var(--accent); font-size: 12px; font-weight: 600; white-space: nowrap; }
  .meter { display: block; height: 3px; background: var(--grid); border-radius: 2px; margin-top: 3px; }
  .meter span { display: block; height: 3px; background: var(--accent); border-radius: 2px; }
  .pass { color: var(--good); } .fail { color: var(--critical); } .part { color: var(--part); }
  .chart { margin: 16px 0 0; } .chart svg { width: 100%; max-width: 760px; height: auto; }
  .chart figcaption { color: var(--muted); font-size: 13px; }
  .grid { stroke: var(--grid); } .axis { stroke: var(--muted); }
  .tick, .axis-title { fill: var(--muted); font-size: 11px; } .label { fill: var(--text); font-size: 12px; }
  .point circle { fill: var(--point); stroke: var(--surface); stroke-width: 2; }
  .point.best circle { fill: var(--accent); } .point.best .label { font-weight: 600; }
  .point:hover circle, .point:focus circle { stroke: var(--text); }
  .leader { fill: none; stroke: var(--muted); stroke-opacity: 0.45; stroke-width: 1; }
  details { margin-top: 16px; } summary { cursor: pointer; color: var(--accent); }
</style></head>
<body><main>
  <h1>Model comparison</h1>
  <p class="sub">The latest eval run of each model on each dataset. Generated ${esc(report.generatedAt.replace("T", " ").slice(0, 16))} UTC.
  <strong>Best value</strong> is the cheapest model within 5 points of the most accurate.</p>
  ${overall}
  ${report.datasets.map(datasetSection).join("\n")}
</main></body></html>`;
}
