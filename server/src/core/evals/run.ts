// Runs the chosen domain's datasets against every model in EVAL_MODELS, one
// LangSmith experiment per dataset and model: the chat's dataset, and one for
// each task that has evals. Compare them in LangSmith: Datasets &
// Experiments -> <dataset> -> select the experiments -> Compare.
//
//   npm run eval                 all models in EVAL_MODELS
//   npm run eval -- <model> …    just the models you name
//
// Each run is also saved to eval-results/ (EVAL_RESULTS_DIR), and
// `npm run eval:report` turns the latest results into a model comparison
// report: accuracy, cost and speed per model.
//
// For CI, set minimum average scores: EVAL_MIN_CORRECTNESS=0.8, EVAL_MIN_GUARD=1,
// EVAL_MIN_TOOLS, EVAL_MIN_RETRIEVAL, EVAL_MIN_FIELDS (each 0 to 1). The run exits with an
// error if any model falls below one, so a pull request can't make answers worse.
import { evaluate } from "langsmith/evaluation";
import { loadDomain } from "../../domains/index.js";
import { createAgent } from "../agent.js";
import { config } from "../config.js";
import type { Turn } from "../conversation.js";
import { parseModelRef } from "../providers.js";
import { createTaskRunner } from "../task.js";
import { saveResults } from "./results.js";
import { flushTraces } from "../tracing.js";
import {
  citesSource,
  correctness,
  costUsd,
  finished,
  guardCorrect,
  retrievedExpected,
  steps,
  usedExpectedTools,
} from "./graders.js";
import { fieldsCorrect, meetsCriterion, taskCost, validOutput } from "./taskGraders.js";

const domain = await loadDomain();

type Target = (inputs: Record<string, unknown>) => Promise<Record<string, unknown>>;
/** Adds how long each case took, for the report. */
const timed =
  (fn: Target): Target =>
  async (inputs) => {
    const started = Date.now();
    const out = await fn(inputs);
    return { ...out, latencyMs: Date.now() - started };
  };
interface Suite {
  name: string;
  datasetName: string;
  target: (model: string) => Target;
  evaluators: unknown[];
}
const suites: Suite[] = [];
if (domain.evals) {
  const ask = createAgent(domain);
  suites.push({
    name: domain.id,
    datasetName: domain.evals.datasetName,
    target: (model) =>
      timed(async (inputs) => ({
        ...(await ask(String(inputs.question), { model, history: (inputs.history as Turn[] | undefined) ?? [] })),
      })),
    evaluators: [
      correctness,
      usedExpectedTools,
      retrievedExpected,
      citesSource,
      guardCorrect,
      finished,
      steps,
      costUsd,
    ],
  });
}
for (const task of domain.tasks ?? []) {
  if (!task.evals) continue;
  const run = createTaskRunner(domain, task);
  suites.push({
    name: `${domain.id}-${task.id}`,
    datasetName: task.evals.datasetName,
    target: (model) => timed(async (inputs) => ({ ...(await run(String(inputs.input), { model })) })),
    evaluators: [
      validOutput,
      fieldsCorrect,
      meetsCriterion,
      taskCost,
      // The task's own checks in code, if it has any.
      ...(task.evals.grade
        ? [
            async ({ inputs, outputs }: { inputs?: Record<string, unknown>; outputs: Record<string, unknown> }) => {
              const output = (outputs as { output?: unknown }).output;
              if (!output) return { key: "task_checks", score: 0, comment: "No valid result" };
              return {
                key: "task_checks",
                ...(await task.evals!.grade!(output as never, String(inputs?.input ?? ""))),
              };
            },
          ]
        : []),
    ],
  });
}
if (!suites.length) throw new Error(`Domain "${domain.id}" has no evals`);
const models = process.argv.slice(2).length ? process.argv.slice(2) : config.evalModels();

// Minimum average score per evaluator, from EVAL_MIN_* settings.
const thresholds = Object.entries({
  correctness: process.env.EVAL_MIN_CORRECTNESS,
  guard_correct: process.env.EVAL_MIN_GUARD,
  used_expected_tools: process.env.EVAL_MIN_TOOLS,
  retrieval_hit: process.env.EVAL_MIN_RETRIEVAL,
  fields_correct: process.env.EVAL_MIN_FIELDS,
})
  .filter(([, v]) => v?.trim())
  .map(([key, v]) => [key, Number(v)] as const);
const failures: string[] = [];

try {
  for (const suite of suites)
    for (const model of models) {
      console.log(`\n=== ${suite.datasetName}: ${model} ===`);
      const results = await evaluate(suite.target(model), {
        data: suite.datasetName,
        evaluators: suite.evaluators as never,
        experimentPrefix: `${suite.name}-${model.replace(/[^a-z0-9]+/gi, "-")}`,
        metadata: {
          domain: domain.id,
          model,
          provider: parseModelRef(model).provider.id,
          judgeModel: config.judgeModel(),
          guardModel: config.guardEnabled() ? config.guardModel() : "off",
        },
        maxConcurrency: 2,
      });

      // Short summary in the terminal; the full breakdown is in LangSmith.
      const totals = new Map<string, { sum: number; n: number }>();
      for (const row of results.results) {
        for (const r of row.evaluationResults.results) {
          if (typeof r.score !== "number") continue;
          const t = totals.get(r.key) ?? { sum: 0, n: 0 };
          t.sum += r.score;
          t.n++;
          totals.set(r.key, t);
        }
      }
      for (const [key, { sum, n }] of totals) {
        const value = key === "cost_usd" ? `$${sum.toFixed(4)} total` : `${(sum / n).toFixed(2)} avg`;
        console.log(`  ${key.padEnd(20)} ${value}`);
      }
      const file = await saveResults({
        domain: domain.id,
        dataset: suite.datasetName,
        model,
        experiment: results.experimentName,
        rows: results.results,
      });
      console.log(`  saved to ${file}`);
      for (const [key, min] of thresholds) {
        const t = totals.get(key);
        if (t && t.sum / t.n < min)
          failures.push(`${suite.datasetName}, ${model}: ${key} ${(t.sum / t.n).toFixed(2)} is below ${min}`);
      }
    }
} finally {
  await flushTraces();
  await domain.close?.();
}

if (failures.length) {
  console.error(`\nBelow the minimum scores:\n  ${failures.join("\n  ")}`);
  process.exitCode = 1;
} else if (thresholds.length) {
  console.log(`\nAll models met the minimum scores (${thresholds.map(([k, v]) => `${k} ≥ ${v}`).join(", ")}).`);
}
