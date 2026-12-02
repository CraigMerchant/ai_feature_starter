import { Client } from "langsmith";
import { getCurrentRunTree } from "langsmith/singletons/traceable";
import { traceable } from "langsmith/traceable";
import { wrapOpenAI } from "langsmith/wrappers";
import { redact, redactionEnabled } from "../redact.js";
import { traceContent, type TraceOptions, type Tracer } from "./types.js";

/**
 * LangSmith, the default. Sends traces only when LANGSMITH_TRACING=true, with
 * LANGSMITH_API_KEY and LANGSMITH_PROJECT.
 */
export function langsmithTracer(): Tracer {
  const hide = !traceContent();
  // Hidden entirely with TRACE_CONTENT=false; otherwise personal details are masked (TRACE_REDACT).
  const mask = hide ? true : redactionEnabled() ? (kv: Record<string, unknown>) => redact(kv) : false;
  const client = new Client({ hideInputs: mask, hideOutputs: mask });

  // LangSmith hands processInputs { args: [...] } for several arguments,
  // { input } for one non-object argument, and the argument itself for one object.
  const argsOf = (inputs: Record<string, unknown>): unknown[] =>
    Array.isArray(inputs.args) ? inputs.args : "input" in inputs ? [inputs.input] : [inputs];
  // ...and processOutputs { outputs } for a result that isn't a plain object.
  const resultOf = (outputs: Record<string, unknown>): unknown =>
    Object.keys(outputs).length === 1 && "outputs" in outputs ? outputs.outputs : outputs;

  return {
    id: "langsmith",
    trace<A extends unknown[], R>(fn: (...args: A) => Promise<R>, o: TraceOptions<A, R>) {
      return traceable(fn, {
        name: o.name,
        run_type: o.kind,
        client,
        metadata: o.metadata,
        ...(o.inputs && { processInputs: (inputs) => o.inputs!(...(argsOf(inputs as Record<string, unknown>) as A)) }),
        ...(o.outputs && {
          processOutputs: (outputs) => o.outputs!(resultOf(outputs as Record<string, unknown>) as R),
        }),
      }) as unknown as (...args: A) => Promise<R>;
    },
    wrapClient: (openai, meta) => wrapOpenAI(openai, { client, metadata: meta }),
    // Only when runs are actually sent; otherwise there's nothing to attach feedback to.
    currentRef: () => {
      if (process.env.LANGSMITH_TRACING !== "true") return undefined;
      const run = getCurrentRunTree(true);
      return run ? { runId: run.id } : undefined;
    },
    recordFeedback: async (ref, f) => {
      // LangSmith's convention for thumbs: score 1 up, 0 down.
      await client.createFeedback(ref.runId, "user_feedback", {
        score: f.score,
        ...(f.comment && !hide && { comment: redact(f.comment) }),
        feedbackSourceType: "app",
      });
    },
    flush: () => client.awaitPendingTraceBatches(),
  };
}
