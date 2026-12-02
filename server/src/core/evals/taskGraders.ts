// Graders for tasks (see core/task.ts): is the result valid, are its fields
// right, and, for free-text fields, does a judge agree it meets the criterion.
import type { TaskResult } from "../task.js";
import { judge, normalise } from "./graders.js";
import type { TaskReference } from "./types.js";

type EvalArgs = {
  inputs?: Record<string, unknown>;
  outputs: Record<string, unknown>;
  referenceOutputs?: Record<string, unknown>;
};
const unpack = ({ inputs, outputs, referenceOutputs }: EvalArgs) => ({
  input: String(inputs?.input ?? ""),
  out: outputs as unknown as TaskResult,
  ref: referenceOutputs as unknown as TaskReference,
});

const same = (got: unknown, want: unknown) =>
  typeof want === "string" && typeof got === "string"
    ? normalise(got) === normalise(want)
    : JSON.stringify(got ?? null) === JSON.stringify(want ?? null);

/** A result that passed the schema. */
export function validOutput(args: EvalArgs) {
  const { out } = unpack(args);
  return {
    key: "valid_output",
    score: out.output ? 1 : 0,
    comment: out.output ? "Valid" : `${out.stopReason}${out.issues.length ? `: ${out.issues.join("; ")}` : ""}`,
  };
}

/** The share of expected fields that are right. The comment lists the wrong ones. */
export function fieldsCorrect(args: EvalArgs) {
  const { out, ref } = unpack(args);
  const fields = Object.entries(ref.expected);
  if (!out.output) return { key: "fields_correct", score: 0, comment: "No valid result" };
  const wrong = fields.filter(([k, v]) => !same(out.output![k], v));
  return {
    key: "fields_correct",
    score: fields.length ? (fields.length - wrong.length) / fields.length : 1,
    comment: wrong.length
      ? `Wrong: ${wrong.map(([k, v]) => `${k} (got ${JSON.stringify(out.output![k])}, want ${JSON.stringify(v)})`).join(", ")}`
      : `All ${fields.length} right`,
  };
}

/** Cases with a criterion: an LLM judge checks the whole result against it. Others get no score. */
export async function meetsCriterion(args: EvalArgs) {
  const { input, out, ref } = unpack(args);
  if (!ref.criterion) return { key: "correctness", comment: "No criterion" };
  if (!out.output) return { key: "correctness", score: 0, comment: "No valid result" };
  return judge(`Process this input:\n${input}`, JSON.stringify(out.output, null, 2), ref.criterion);
}

export function taskCost(args: EvalArgs) {
  const cost = unpack(args).out.usage.costUsd;
  return { key: "cost_usd", score: cost ?? 0, comment: cost === null ? "Provider returned no cost" : undefined };
}
