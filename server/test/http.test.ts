import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, describe, it } from "node:test";

const { fetchJson, ExternalApiError, clearHttpCache } = await import("../src/core/http.js");

// A fake outside API. Each path decides how it behaves; `hits` counts requests per path.
const hits = new Map<string, number>();
const server = http.createServer((req, res) => {
  const path = req.url!.split("?")[0];
  const n = (hits.get(path) ?? 0) + 1;
  hits.set(path, n);
  const json = (status: number, body: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(JSON.stringify(body));
  };
  if (path === "/ok") return json(200, { n });
  if (path === "/flaky") return n < 3 ? json(503, { error: "busy" }) : json(200, { n });
  if (path === "/limited") return n === 1 ? json(429, {}, { "retry-after": "1" }) : json(200, { n });
  if (path === "/missing") return json(404, { error: "no" });
  if (path === "/slow") return void setTimeout(() => json(200, {}), 500);
  json(500, {});
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
after(() => server.close());
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const opts = { service: "Test API", retries: 2 };

describe("outside APIs (fetchJson)", () => {
  it("retries a 503 and returns the reply", async () => {
    const r = await fetchJson<{ n: number }>(`${base}/flaky`, opts);
    assert.equal(r.data.n, 3);
  });

  it("waits as long as Retry-After asks after a 429", async () => {
    const started = Date.now();
    const r = await fetchJson<{ n: number }>(`${base}/limited`, opts);
    assert.equal(r.data.n, 2);
    assert.ok(Date.now() - started >= 900);
  });

  it("doesn't retry a 404, and says the service isn't available", async () => {
    await assert.rejects(fetchJson(`${base}/missing`, opts), (err: unknown) => {
      assert.ok(err instanceof ExternalApiError);
      assert.equal(err.status, 404);
      assert.match(err.message, /Test API isn't available.*don't guess/);
      return true;
    });
    assert.equal(hits.get("/missing"), 1);
  });

  it("gives up on a slow service after the timeout", async () => {
    await assert.rejects(fetchJson(`${base}/slow`, { ...opts, timeoutMs: 100, retries: 0 }), /timed out/);
  });

  it("reuses a cached reply, and shares one call between identical requests", async () => {
    clearHttpCache();
    hits.delete("/ok");
    const [a, b] = await Promise.all([
      fetchJson(`${base}/ok`, { ...opts, cacheTtlMs: 60_000 }),
      fetchJson(`${base}/ok`, { ...opts, cacheTtlMs: 60_000 }),
    ]);
    const c = await fetchJson(`${base}/ok`, { ...opts, cacheTtlMs: 60_000 });
    assert.equal(hits.get("/ok"), 1, "one request to the API");
    assert.deepEqual([a.cached, b.cached, c.cached], [false, false, true]);
    assert.equal(c.fetchedAt, a.fetchedAt, "says when the data was really fetched");
  });
});
