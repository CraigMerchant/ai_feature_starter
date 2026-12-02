import assert from "node:assert/strict";
import http from "node:http";
import { after, describe, it } from "node:test";
import OpenAI from "openai";
import { fakeModel } from "./helpers.js";

// A fake OTLP collector that keeps what it receives.
const received: any[] = [];
const collector = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    received.push({ auth: req.headers.authorization, body: JSON.parse(body) });
    res.end("{}");
  });
});
await new Promise<void>((r) => collector.listen(0, "127.0.0.1", r));
const model = await fakeModel(() => ({ text: "Hello", usage: { prompt: 12, completion: 2, cost: 0.0001 } }));
Object.assign(process.env, {
  TRACING: "otel",
  TRACE_CONTENT: "false",
  OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${(collector.address() as { port: number }).port}`,
  OTEL_EXPORTER_OTLP_HEADERS: "Authorization=Basic%20dGVzdA==",
});
after(() => {
  collector.close();
  model.close();
});

const { tracer, flushTraces } = await import("../src/core/tracing.js");

describe("OpenTelemetry tracing", () => {
  it("records nested spans with tokens, keeps content out when asked, and sends auth headers", async () => {
    const client = tracer.wrapClient(new OpenAI({ baseURL: model.url, apiKey: "x", maxRetries: 0 }), {
      provider: "test",
    });
    const tool = tracer.trace(async (q: string) => q.length, { name: "a_tool", kind: "tool" });
    const ask = tracer.trace(
      async (question: string) => {
        const stream = await client.chat.completions.create({
          model: "m",
          messages: [{ role: "user", content: question }],
          stream: true,
          stream_options: { include_usage: true },
        });
        for await (const _ of stream) {
          // drain
        }
        await tool(question);
        return "done";
      },
      { name: "ask_test", kind: "chain" },
    );
    await ask("a private question");
    await flushTraces();

    assert.equal(received[0].auth, "Basic dGVzdA==");
    const spans = received.flatMap((r) => r.body.resourceSpans[0].scopeSpans[0].spans);
    assert.equal(spans.length, 3);
    assert.equal(new Set(spans.map((s: any) => s.traceId)).size, 1, "one trace");
    const root = spans.find((s: any) => !s.parentSpanId);
    assert.equal(root.name, "ask_test");
    const llm = spans.find((s: any) => s.name === "chat m");
    const attr = (s: any, k: string) => s.attributes.find((a: any) => a.key === k)?.value;
    assert.equal(llm.parentSpanId, root.spanId);
    assert.equal(attr(llm, "gen_ai.usage.input_tokens").intValue, "12");
    assert.ok(!JSON.stringify(received).includes("a private question"), "TRACE_CONTENT=false keeps the question out");
  });

  it("adds feedback to the question's trace as a span", async () => {
    received.length = 0;
    let refs: Record<string, Record<string, string>> = {};
    await tracer.trace(
      async () => {
        refs = tracer.currentRefs();
      },
      { name: "ask_rated", kind: "chain" },
    )();
    await tracer.recordFeedbackAll(refs, { score: 0, comment: "Wrong park" });
    await flushTraces();
    const spans = received.flatMap((r) => r.body.resourceSpans[0].scopeSpans[0].spans);
    const ask = spans.find((s: any) => s.name === "ask_rated");
    const fb = spans.find((s: any) => s.name === "user_feedback");
    assert.equal(fb.traceId, ask.traceId);
    assert.equal(fb.parentSpanId, ask.spanId);
    assert.equal(fb.attributes.find((a: any) => a.key === "feedback.score").value.intValue, "0");
    assert.ok(!JSON.stringify(fb).includes("Wrong park"), "TRACE_CONTENT=false keeps the comment out too");
  });
});
