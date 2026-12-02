import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import type OpenAI from "openai";
import { redact } from "../redact.js";
import { traceContent, type RunKind, type TraceOptions, type Tracer } from "./types.js";

/**
 * OpenTelemetry, exported over OTLP/HTTP as JSON, so it needs no extra packages.
 * Works with any OTLP backend: Langfuse, Arize Phoenix, Grafana, Honeycomb,
 * Jaeger, Datadog, or Azure Monitor and AWS X-Ray through an OpenTelemetry Collector.
 *
 * Settings, as standard OpenTelemetry variables:
 *   OTEL_EXPORTER_OTLP_ENDPOINT          e.g. http://localhost:4318 (/v1/traces is added)
 *   OTEL_EXPORTER_OTLP_TRACES_ENDPOINT   the full traces URL, used as-is
 *   OTEL_EXPORTER_OTLP_HEADERS           e.g. Authorization=Basic%20abc123 (comma-separated, URL-encoded)
 *   OTEL_SERVICE_NAME                    default ai-feature-starter
 *
 * Spans carry both the OpenTelemetry GenAI attributes (gen_ai.*) and OpenInference
 * attributes (openinference.span.kind, input.value, output.value), which LLM
 * observability tools read to show model calls, tools and retrievals properly.
 */

interface Span {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: number;
  startTimeUnixNano: string;
  endTimeUnixNano?: string;
  attributes: Record<string, string | number | boolean>;
  status: { code: number; message?: string };
}

const MAX_ATTRIBUTE_CHARS = 32_000;
const BATCH_SIZE = 50;
const FLUSH_EVERY_MS = 2_000;

const OPENINFERENCE_KIND: Record<RunKind, string> = {
  chain: "CHAIN",
  llm: "LLM",
  tool: "TOOL",
  retriever: "RETRIEVER",
};

const nowNanos = () => (BigInt(Date.now()) * 1_000_000n + (process.hrtime.bigint() % 1_000_000n)).toString();
const hex = (bytes: number) => randomBytes(bytes).toString("hex");

function json(value: unknown): string {
  let s: string;
  try {
    s = typeof value === "string" ? value : JSON.stringify(value);
  } catch {
    s = String(value);
  }
  return s.length > MAX_ATTRIBUTE_CHARS ? `${s.slice(0, MAX_ATTRIBUTE_CHARS)}…` : s;
}

function headersFromEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of (process.env.OTEL_EXPORTER_OTLP_HEADERS ?? "").split(",")) {
    const i = pair.indexOf("=");
    if (i > 0) out[decodeURIComponent(pair.slice(0, i).trim())] = decodeURIComponent(pair.slice(i + 1).trim());
  }
  return out;
}

function tracesUrl(): string {
  const full = process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT?.trim();
  if (full) return full;
  const base = process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim();
  if (!base) throw new Error("TRACING includes otel, but OTEL_EXPORTER_OTLP_ENDPOINT is not set");
  return `${base.replace(/\/+$/, "")}/v1/traces`;
}

const toAttributes = (attrs: Span["attributes"]) =>
  Object.entries(attrs).map(([key, v]) => ({
    key,
    value:
      typeof v === "number"
        ? Number.isInteger(v)
          ? { intValue: String(v) }
          : { doubleValue: v }
        : typeof v === "boolean"
          ? { boolValue: v }
          : { stringValue: v },
  }));

export function otelTracer(): Tracer {
  const url = tracesUrl();
  const headers = { "Content-Type": "application/json", ...headersFromEnv() };
  const serviceName = process.env.OTEL_SERVICE_NAME?.trim() || "ai-feature-starter";
  const withContent = traceContent();
  const context = new AsyncLocalStorage<Span>();
  let queue: Span[] = [];
  let warned = false;

  async function exportBatch(spans: Span[]) {
    const body = {
      resourceSpans: [
        {
          resource: { attributes: toAttributes({ "service.name": serviceName }) },
          scopeSpans: [
            {
              scope: { name: "ai-feature-starter" },
              spans: spans.map((s) => ({ ...s, attributes: toAttributes(s.attributes) })),
            },
          ],
        },
      ],
    };
    try {
      const res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
      if (!res.ok && !warned) {
        warned = true;
        console.warn(
          `[tracing] OTLP export to ${url} failed: ${res.status} ${await res.text().catch(() => "")}`.slice(0, 300),
        );
      }
    } catch (err) {
      if (!warned) {
        warned = true;
        console.warn(`[tracing] OTLP export to ${url} failed: ${err instanceof Error ? err.message : err}`);
      }
    }
  }

  async function flush() {
    while (queue.length) {
      const batch = queue.slice(0, BATCH_SIZE);
      queue = queue.slice(BATCH_SIZE);
      await exportBatch(batch);
    }
  }
  setInterval(() => void flush(), FLUSH_EVERY_MS).unref();

  function start(name: string, kind: RunKind, attributes: Span["attributes"] = {}): Span {
    const parent = context.getStore();
    return {
      traceId: parent?.traceId ?? hex(16),
      spanId: hex(8),
      ...(parent && { parentSpanId: parent.spanId }),
      name,
      kind: kind === "llm" ? 3 : 1, // CLIENT for calls to a model provider, otherwise INTERNAL
      startTimeUnixNano: nowNanos(),
      attributes: { "openinference.span.kind": OPENINFERENCE_KIND[kind], ...attributes },
      status: { code: 0 },
    };
  }

  function end(span: Span, error?: unknown) {
    span.endTimeUnixNano = nowNanos();
    span.status = error ? { code: 2, message: error instanceof Error ? error.message : String(error) } : { code: 1 };
    queue.push(span);
    if (queue.length >= BATCH_SIZE) void flush();
  }

  const setContent = (span: Span, key: "input.value" | "output.value", value: unknown) => {
    if (withContent && value !== undefined) span.attributes[key] = json(redact(value));
  };

  function recordUsage(span: Span, usage: (OpenAI.CompletionUsage & { cost?: number }) | null | undefined) {
    if (!usage) return;
    span.attributes["gen_ai.usage.input_tokens"] = usage.prompt_tokens ?? 0;
    span.attributes["gen_ai.usage.output_tokens"] = usage.completion_tokens ?? 0;
    span.attributes["llm.token_count.prompt"] = usage.prompt_tokens ?? 0;
    span.attributes["llm.token_count.completion"] = usage.completion_tokens ?? 0;
    if (typeof usage.cost === "number") span.attributes["gen_ai.usage.cost"] = usage.cost;
  }

  return {
    id: "otel",

    trace<A extends unknown[], R>(fn: (...args: A) => Promise<R>, o: TraceOptions<A, R>) {
      return async (...args: A): Promise<R> => {
        const span = start(
          o.name,
          o.kind,
          Object.fromEntries(
            Object.entries(o.metadata ?? {}).map(([k, v]) => [
              `metadata.${k}`,
              typeof v === "object" ? json(v) : (v as string),
            ]),
          ),
        );
        setContent(span, "input.value", o.inputs ? o.inputs(...args) : args.length === 1 ? args[0] : args);
        try {
          const result = await context.run(span, () => fn(...args));
          setContent(span, "output.value", o.outputs ? o.outputs(result) : result);
          end(span);
          return result;
        } catch (err) {
          end(span, err);
          throw err;
        }
      };
    },

    wrapClient(client, meta) {
      const completions = client.chat.completions;
      const create = completions.create.bind(completions) as (body: any, options?: any) => Promise<any>;
      (completions as any).create = async (body: any, options?: any) => {
        const span = start(`chat ${body.model}`, "llm", {
          "gen_ai.operation.name": "chat",
          "gen_ai.provider.name": meta.provider,
          "gen_ai.request.model": body.model,
          "llm.model_name": body.model,
          ...(body.max_tokens != null && { "gen_ai.request.max_tokens": body.max_tokens }),
          ...(body.temperature != null && { "gen_ai.request.temperature": body.temperature }),
        });
        setContent(span, "input.value", {
          messages: body.messages,
          tools: body.tools?.map((t: any) => t.function?.name),
        });
        let response: any;
        try {
          response = await context.run(span, () => create(body, options));
        } catch (err) {
          end(span, err);
          throw err;
        }
        if (!body.stream) {
          recordUsage(span, response.usage);
          setContent(span, "output.value", response.choices?.[0]?.message);
          end(span);
          return response;
        }
        // A stream: pass chunks through as they come, and end the span when it finishes.
        let text = "";
        const toolCalls: string[] = [];
        async function* relay() {
          try {
            for await (const chunk of response) {
              if (chunk.usage) recordUsage(span, chunk.usage);
              const delta = chunk.choices?.[0]?.delta;
              if (delta?.content) text += delta.content;
              for (const t of delta?.tool_calls ?? []) if (t.function?.name) toolCalls.push(t.function.name);
              yield chunk;
            }
            setContent(span, "output.value", { content: text || null, tool_calls: toolCalls });
            end(span);
          } catch (err) {
            end(span, err);
            throw err;
          }
        }
        return relay();
      };

      const embeddings = client.embeddings;
      const embed = embeddings.create.bind(embeddings) as (body: any, options?: any) => Promise<any>;
      (embeddings as any).create = async (body: any, options?: any) => {
        const span = start(`embeddings ${body.model}`, "llm", {
          "gen_ai.operation.name": "embeddings",
          "gen_ai.provider.name": meta.provider,
          "gen_ai.request.model": body.model,
          "embedding.count": Array.isArray(body.input) ? body.input.length : 1,
        });
        try {
          const res = await context.run(span, () => embed(body, options));
          if (res.usage) span.attributes["gen_ai.usage.input_tokens"] = res.usage.prompt_tokens ?? 0;
          end(span);
          return res;
        } catch (err) {
          end(span, err);
          throw err;
        }
      };
      return client;
    },

    currentRef: () => {
      const span = context.getStore();
      return span ? { traceId: span.traceId, spanId: span.spanId } : undefined;
    },

    // OpenTelemetry has no feedback API, so feedback is a short span inside the
    // question's trace: backends show it alongside the answer it rates.
    recordFeedback: async (ref, f) => {
      const now = nowNanos();
      queue.push({
        traceId: ref.traceId,
        spanId: hex(8),
        parentSpanId: ref.spanId,
        name: "user_feedback",
        kind: 1,
        startTimeUnixNano: now,
        endTimeUnixNano: now,
        attributes: {
          "openinference.span.kind": "EVALUATOR",
          "feedback.name": "user_feedback",
          "feedback.score": f.score,
          ...(f.comment && withContent && { "feedback.comment": json(redact(f.comment)) }),
        },
        status: { code: 1 },
      });
    },

    flush,
  };
}
