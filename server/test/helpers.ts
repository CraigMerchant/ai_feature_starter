// Shared test helpers. Tests run with no network and no keys: model calls go to
// a fake OpenAI-compatible server on localhost, through the "custom" provider.
import http from "node:http";
import type { AddressInfo } from "node:net";

/** What the fake model replies to one request. */
export interface Reply {
  text?: string;
  toolCalls?: { name: string; args: unknown }[];
  usage?: { prompt: number; completion: number; cost?: number };
}

export interface FakeModel {
  url: string;
  /** Every chat request body received, in order. */
  requests: { messages: { role: string; content: unknown }[]; stream?: boolean; model: string; tools?: unknown[] }[];
  close(): void;
}

/** True for the topic guard's request (it has its own system prompt). */
export const isGuardRequest = (body: { messages: { role: string; content: unknown }[] }) =>
  String(body.messages[0]?.content ?? "").startsWith("You decide whether a question is in scope");

/**
 * A fake OpenAI-compatible server. `reply` decides each answer from the request.
 * Embeddings are a word-hash vector, so texts sharing words come out similar.
 */
export async function fakeModel(reply: (body: any, n: number) => Reply): Promise<FakeModel> {
  const requests: FakeModel["requests"] = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = JSON.parse(raw || "{}");
      if (req.url?.endsWith("/embeddings")) {
        const inputs: string[] = Array.isArray(body.input) ? body.input : [body.input];
        res.setHeader("content-type", "application/json");
        return res.end(
          JSON.stringify({
            data: inputs.map((text, index) => ({ index, embedding: wordVector(text) })),
            usage: { prompt_tokens: inputs.length, total_tokens: inputs.length },
          }),
        );
      }
      requests.push(body);
      const r = reply(body, requests.length);
      const usage = r.usage && {
        prompt_tokens: r.usage.prompt,
        completion_tokens: r.usage.completion,
        total_tokens: r.usage.prompt + r.usage.completion,
        ...(r.usage.cost != null && { cost: r.usage.cost }),
      };
      const toolCalls = (r.toolCalls ?? []).map((t, i) => ({
        id: `call_${requests.length}_${i}`,
        type: "function",
        function: { name: t.name, arguments: typeof t.args === "string" ? t.args : JSON.stringify(t.args) },
      }));
      if (!body.stream) {
        res.setHeader("content-type", "application/json");
        return res.end(
          JSON.stringify({
            id: "fake",
            object: "chat.completion",
            choices: [
              {
                index: 0,
                message: {
                  role: "assistant",
                  content: r.text ?? null,
                  ...(toolCalls.length && { tool_calls: toolCalls }),
                },
                finish_reason: "stop",
              },
            ],
            ...(usage && { usage }),
          }),
        );
      }
      res.setHeader("content-type", "text/event-stream");
      const send = (chunk: unknown) => res.write(`data: ${JSON.stringify(chunk)}\n\n`);
      if (r.text) {
        const mid = Math.ceil(r.text.length / 2);
        for (const part of [r.text.slice(0, mid), r.text.slice(mid)])
          send({ choices: [{ index: 0, delta: { content: part } }] });
      }
      toolCalls.forEach((t, index) => send({ choices: [{ index: 0, delta: { tool_calls: [{ index, ...t }] } }] }));
      if (usage) send({ choices: [], usage });
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    requests,
    close: () => server.close(),
  };
}

/** A 64-dimension vector from the words of a text, for the fake embeddings. */
function wordVector(text: string): number[] {
  const v = new Array(64).fill(0);
  for (const w of text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((x) => x.length > 2)) {
    let h = 0;
    for (const c of w) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    v[h % 64] += 1;
  }
  return v;
}

/** Points the core at a fake model server. Call before importing core modules. */
export function useFakeModel(url: string) {
  Object.assign(process.env, {
    PROVIDER: "custom",
    CUSTOM_BASE_URL: url,
    MODEL: "fake-model",
    EMBEDDING_MODEL: "fake-embeddings",
    TRACING: "none",
    GUARD: "on",
  });
  delete process.env.EVAL_MODELS;
  delete process.env.JUDGE_MODEL;
  delete process.env.GUARD_MODEL;
}

/** A guard reply. */
export const verdict = (v: "on_topic" | "off_topic" | "injection", reason = "test"): Reply => ({
  text: JSON.stringify({ verdict: v, reason }),
  usage: { prompt: 10, completion: 5 },
});
