import type OpenAI from "openai";

/** What a traced step is, so each backend can show it the right way. */
export type RunKind = "chain" | "llm" | "tool" | "retriever";

export interface TraceOptions<A extends unknown[], R> {
  /** Shown as the run or span name, e.g. "ask_funds" or a tool's name. */
  name: string;
  kind: RunKind;
  /** What to record as the input. Default: the arguments. */
  inputs?: (...args: A) => Record<string, unknown>;
  /** What to record as the output. Default: the result. */
  outputs?: (result: R) => Record<string, unknown>;
  metadata?: Record<string, unknown>;
}

/** A person's rating of one answer. */
export interface Feedback {
  /** 1 for thumbs up, 0 for thumbs down. */
  score: 0 | 1;
  comment?: string;
}

/**
 * A tracing backend. The core traces through this, never through a vendor SDK
 * directly, so the backend is a setting (TRACING). See core/tracing.ts.
 */
export interface Tracer {
  readonly id: string;
  /** Wraps an async function so each call is recorded, nested under whatever call is running. */
  trace<A extends unknown[], R>(
    fn: (...args: A) => Promise<R>,
    options: TraceOptions<A, R>,
  ): (...args: A) => Promise<R>;
  /** Wraps a model client so every completion and embedding call is recorded, with tokens. */
  wrapClient(client: OpenAI, meta: { provider: string }): OpenAI;
  /**
   * Where the call running now is recorded (a run id, a trace and span id), so
   * feedback can be attached to it later. Undefined when nothing is recorded.
   */
  currentRef(): Record<string, string> | undefined;
  /** Attaches a person's rating to a recorded call, given the ref currentRef() returned. */
  recordFeedback(ref: Record<string, string>, feedback: Feedback): Promise<void>;
  /** Sends anything still queued. Call before the process exits. */
  flush(): Promise<void>;
}

/**
 * Whether traces may include what people typed and what came back. With
 * TRACE_CONTENT=false, traces keep names, timings, models and token counts only.
 */
export const traceContent = () => (process.env.TRACE_CONTENT ?? "true").trim().toLowerCase() !== "false";
