import { langsmithTracer } from "./tracers/langsmith.js";
import { otelTracer } from "./tracers/otel.js";
import type { Feedback, Tracer } from "./tracers/types.js";

export type { Feedback, RunKind, TraceOptions, Tracer } from "./tracers/types.js";

/**
 * Tracing backends, chosen with TRACING (comma-separated):
 *   langsmith  the default; sends only when LANGSMITH_TRACING=true
 *   otel       OpenTelemetry over OTLP (see tracers/otel.ts)
 *   none       no tracing
 * e.g. TRACING=langsmith,otel sends to both. TRACE_CONTENT=false leaves out
 * questions, answers and tool data, keeping names, timings and token counts.
 *
 * Evals use LangSmith datasets and experiments whatever TRACING says.
 *
 * To add a backend, write a Tracer (see tracers/types.ts) and add it below.
 */
const tracers: Record<string, () => Tracer> = {
  langsmith: langsmithTracer,
  otel: otelTracer,
};

/**
 * The tracers in use as one: each call is recorded by all of them. A ref is
 * keyed by tracer, e.g. { langsmith: { runId }, otel: { traceId, spanId } },
 * so feedback reaches each tracer with its own ref.
 */
export interface TraceRefs {
  [tracerId: string]: Record<string, string>;
}

function combine(
  list: Tracer[],
): Tracer & { currentRefs(): TraceRefs; recordFeedbackAll(refs: TraceRefs, f: Feedback): Promise<void> } {
  return {
    id: list.map((t) => t.id).join(",") || "none",
    trace: (fn, options) => list.reduce((wrapped, t) => t.trace(wrapped, options), fn),
    wrapClient: (client, meta) => list.reduce((c, t) => t.wrapClient(c, meta), client),
    currentRef: () => undefined,
    recordFeedback: async () => {},
    currentRefs: () => {
      const refs: TraceRefs = {};
      for (const t of list) {
        const ref = t.currentRef();
        if (ref) refs[t.id] = ref;
      }
      return refs;
    },
    recordFeedbackAll: async (refs, f) => {
      await Promise.all(list.filter((t) => refs[t.id]).map((t) => t.recordFeedback(refs[t.id], f)));
    },
    flush: async () => {
      await Promise.all(list.map((t) => t.flush()));
    },
  };
}

function fromEnv() {
  const ids = (process.env.TRACING ?? "langsmith")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s && s !== "none");
  return combine(
    ids.map((id) => {
      const make = tracers[id];
      if (!make) throw new Error(`Unknown TRACING "${id}". Known: ${[...Object.keys(tracers), "none"].join(", ")}`);
      return make();
    }),
  );
}

/** The tracer the whole core uses. */
export const tracer = fromEnv();

export async function flushTraces(): Promise<void> {
  await tracer.flush();
}
