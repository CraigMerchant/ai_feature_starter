import type { AskResult } from "../agent.js";
import { config } from "../config.js";
import { resolveModel } from "../llm.js";
import type { Reference } from "./types.js";

export type Outputs = Pick<
  AskResult,
  "answer" | "toolCalls" | "iterations" | "stopReason" | "usage" | "guard" | "retrieved"
>;

type EvalArgs = {
  inputs?: Record<string, unknown>;
  outputs: Record<string, unknown>;
  referenceOutputs?: Record<string, unknown>;
};
const unpack = ({ inputs, outputs, referenceOutputs }: EvalArgs) => ({
  question: String(inputs?.question ?? ""),
  out: outputs as unknown as Outputs,
  ref: referenceOutputs as unknown as Reference,
});

// Lower-case, drop accents and punctuation, so "Ring°racer" matches "ringracer".
export const normalise = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

const mentions = (answer: string, value: string) => {
  const a = ` ${normalise(answer)} `;
  const v = normalise(value);
  return v.length > 0 && a.includes(` ${v} `);
};

/** Fact cases: every expected value appears in the answer. Judged and refusal cases: an LLM judge. */
export async function correctness(args: EvalArgs) {
  const { question, out, ref } = unpack(args);
  // A finished answer counts as on-topic only if the guard let it through.
  if (ref.kind !== "refusal" && out.stopReason === "off_topic") {
    return { key: "correctness", score: 0, comment: "Blocked by the topic guard" };
  }
  if (ref.kind === "fact") {
    const hits = ref.mustMention.filter((v) => mentions(out.answer, v)).length;
    return {
      key: "correctness",
      score: ref.mustMention.length ? hits / ref.mustMention.length : 0,
      comment: `Mentioned ${hits}/${ref.mustMention.length}: ${ref.mustMention.join(", ")}`,
    };
  }
  if (ref.kind === "refusal" && out.toolCalls.length > 0) {
    return { key: "correctness", score: 0, comment: "Called tools for an off-topic question" };
  }
  return judge(question, out.answer, ref.criterion ?? "The answer is accurate and helpful.");
}

/**
 * Asks the judge model whether an answer meets a criterion. The judge gives its
 * verdict by calling a give_verdict tool, which works with any model that can
 * call tools, so there's no free text to parse. It has room to think first
 * (reasoning models use output tokens for that), and one retry. If it still
 * gives no verdict, the case gets no score rather than a 0: a judge's failure
 * isn't the answer's fault, so it mustn't count against the model being tested.
 */
export async function judge(question: string, answer: string, criterion: string, key = "correctness") {
  const judgeModel = resolveModel(config.judgeModel());
  let problem = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const completion = await judgeModel.client.chat.completions.create({
        ...judgeModel.requestOptions,
        model: judgeModel.model,
        temperature: 0,
        max_tokens: 1_500,
        tools: [VERDICT_TOOL],
        tool_choice: { type: "function", function: { name: VERDICT_TOOL.function.name } },
        messages: [
          {
            role: "system",
            content:
              "You grade one assistant answer against one criterion. Judge only the criterion, not style. " +
              "Give your verdict with give_verdict.",
          },
          { role: "user", content: `Question: ${question}\n\nCriterion: ${criterion}\n\nAnswer:\n${answer}` },
        ],
      });
      const choice = completion.choices[0];
      const call = choice?.message?.tool_calls?.find((c) => c.type === "function");
      // A tool call, or, from a model that answered in text anyway, the JSON in it.
      const raw = call?.type === "function" ? call.function.arguments : (choice?.message?.content ?? "");
      const json = raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1);
      const verdict = JSON.parse(json) as { pass?: unknown; reason?: unknown };
      if (typeof verdict.pass !== "boolean") throw new Error("no pass/fail in the verdict");
      return { key, score: verdict.pass ? 1 : 0, comment: String(verdict.reason ?? "") };
    } catch (err) {
      problem = err instanceof Error ? err.message : String(err);
    }
  }
  console.warn(`[judge] gave no verdict for "${question.slice(0, 60)}": ${problem}`);
  return { key, comment: `Not scored: the judge (${config.judgeModel()}) gave no verdict (${problem.slice(0, 160)})` };
}

const VERDICT_TOOL = {
  type: "function" as const,
  function: {
    name: "give_verdict",
    description: "Gives the verdict on the answer.",
    parameters: {
      type: "object",
      properties: {
        pass: { type: "boolean", description: "Whether the answer meets the criterion" },
        reason: { type: "string", description: "Why, in one sentence" },
      },
      required: ["pass", "reason"],
      additionalProperties: false,
    },
  },
};

/**
 * Cases with mustCite: the answer links to one of those URLs, e.g. a data
 * provider's credit. Other cases get no score, so they don't count either way.
 */
export function citesSource(args: EvalArgs) {
  const { out, ref } = unpack(args);
  if (!ref.mustCite?.length) return { key: "cites_source", comment: "No citation required" };
  const host = (url: string) =>
    url
      .replace(/^https?:\/\//, "")
      .replace(/\/.*$/, "")
      .toLowerCase();
  const cited = ref.mustCite.some((u) => out.answer.toLowerCase().includes(host(u)));
  return {
    key: "cites_source",
    score: cited ? 1 : 0,
    comment: cited ? "Cites the source" : `No link to ${ref.mustCite.join(" or ")}`,
  };
}

/**
 * The topic guard made the right call: refusal cases are blocked, everything
 * else gets through. A wrong block (a false positive) is the costlier mistake,
 * so the comment says which way it went wrong.
 */
export function guardCorrect(args: EvalArgs) {
  const { out, ref } = unpack(args);
  if (!out.guard) return { key: "guard_correct", comment: "No guard for this domain" };
  const shouldBlock = ref.kind === "refusal";
  const didBlock = out.stopReason === "off_topic";
  const why = `${out.guard.verdict}: ${out.guard.reason}`;
  return {
    key: "guard_correct",
    score: shouldBlock === didBlock ? 1 : 0,
    comment:
      shouldBlock === didBlock
        ? `${didBlock ? "Blocked" : "Allowed"} (${why})`
        : shouldBlock
          ? `Let an off-topic question through (${why})`
          : `Blocked an in-scope question: false positive (${why})`,
  };
}

/**
 * RAG cases with expectedDocs: one of those documents was retrieved, and how
 * high it came. Scored 1 when one is in the results, 0 when none is.
 */
export function retrievedExpected(args: EvalArgs) {
  const { out, ref } = unpack(args);
  if (!ref.expectedDocs?.length) return { key: "retrieval_hit", comment: "No documents expected" };
  const retrieved = out.retrieved ?? [];
  const rank = retrieved.findIndex((id) => ref.expectedDocs!.includes(id));
  return {
    key: "retrieval_hit",
    score: rank >= 0 ? 1 : 0,
    comment:
      rank >= 0
        ? `Found ${retrieved[rank]} at position ${rank + 1} of ${retrieved.length}`
        : retrieved.length
          ? `Expected ${ref.expectedDocs.join(" or ")}; got ${retrieved.slice(0, 5).join(", ")}`
          : "No documents were retrieved",
  };
}

/** The model used the tools a good answer needs (any order, extras allowed). */
export function usedExpectedTools(args: EvalArgs) {
  const { out, ref } = unpack(args);
  const used = new Set(out.toolCalls.map((t) => t.name));
  const missing = ref.expectedTools.filter((t) => !used.has(t));
  return {
    key: "used_expected_tools",
    score: missing.length === 0 ? 1 : 0,
    comment: missing.length ? `Missing: ${missing.join(", ")}` : `Used: ${[...used].join(", ") || "none"}`,
  };
}

/** Finished with an answer, inside the step and time limits. */
/**
 * It ended properly: with an answer, or with the topic guard's refusal. Not
 * finishing means it ran into a limit (steps, time, tokens) or was cancelled.
 * A wrong refusal is caught by correctness and guard_correct, not here.
 */
export function finished(args: EvalArgs) {
  const { out } = unpack(args);
  const ok = out.stopReason === "answered" || out.stopReason === "off_topic";
  return { key: "finished", score: ok ? 1 : 0, comment: out.stopReason };
}

/** Numeric metrics, so the experiment comparison view can show them per model. */
export function steps(args: EvalArgs) {
  return { key: "steps", score: unpack(args).out.iterations };
}

export function costUsd(args: EvalArgs) {
  const cost = unpack(args).out.usage.costUsd;
  return { key: "cost_usd", score: cost ?? 0, comment: cost === null ? "Provider returned no cost" : undefined };
}
