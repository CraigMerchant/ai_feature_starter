// Calling other companies' APIs from a tool. Their APIs are slow sometimes,
// down sometimes, and rate limited, so fetchJson() adds what a tool needs
// around fetch():
//
// - a timeout, so a hung API can't use up the question's time
// - retries with backoff for errors worth retrying (network errors, timeouts,
//   429 and 5xx), honouring Retry-After
// - a short in-memory cache, so the same request within cacheTtlMs (from one
//   visitor or many) doesn't call the API again, and identical requests in
//   flight share one call
// - an error the model can act on: say the service is unavailable, don't guess

export class ExternalApiError extends Error {
  constructor(
    readonly service: string,
    readonly detail: string,
    readonly status?: number,
  ) {
    super(`${service} isn't available right now (${detail}). Say so, and don't guess what it would have said.`);
  }
}

export interface FetchJsonOptions {
  /** The service's name, for errors and logs, e.g. "Open-Meteo". */
  service: string;
  /** Per attempt. Default 8 seconds. */
  timeoutMs?: number;
  /** Extra attempts after the first. Default 2. */
  retries?: number;
  /** How long to reuse a reply. Default 0 (no cache). */
  cacheTtlMs?: number;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

export interface JsonReply<T> {
  data: T;
  /** When the data was fetched from the service (earlier than now if it came from the cache). */
  fetchedAt: string;
  cached: boolean;
}

const MAX_CACHED = 500;
const cache = new Map<string, { at: number; data: unknown }>();
const inFlight = new Map<string, Promise<{ at: number; data: unknown }>>();

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(t), reject(signal.reason)), { once: true });
  });

const retryable = (status: number) => status === 429 || status >= 500;

/** Clears the cache. For tests. */
export const clearHttpCache = () => cache.clear();

async function attempt(url: string, o: FetchJsonOptions): Promise<{ at: number; data: unknown }> {
  const retries = o.retries ?? 2;
  let last = "no reply";
  let lastStatus: number | undefined;
  for (let i = 0; i <= retries; i++) {
    let wait = 300 * 2 ** i;
    try {
      const signal = AbortSignal.any([AbortSignal.timeout(o.timeoutMs ?? 8_000), ...(o.signal ? [o.signal] : [])]);
      const res = await fetch(url, { headers: { Accept: "application/json", ...o.headers }, signal });
      if (res.ok) return { at: Date.now(), data: await res.json() };
      lastStatus = res.status;
      last = `HTTP ${res.status}`;
      if (!retryable(res.status)) break;
      const after = Number(res.headers.get("retry-after"));
      if (after > 0) wait = Math.min(after * 1000, 5_000);
    } catch (err) {
      if (o.signal?.aborted) throw err;
      last = err instanceof Error && err.name === "TimeoutError" ? "timed out" : "couldn't connect";
    }
    if (i < retries) {
      console.warn(`[http] ${o.service}: ${last}, retrying in ${wait}ms`);
      await sleep(wait, o.signal);
    }
  }
  throw new ExternalApiError(o.service, last, lastStatus);
}

/** GETs JSON from another service, with a timeout, retries and an optional cache. See the top of this file. */
export async function fetchJson<T>(url: string, options: FetchJsonOptions): Promise<JsonReply<T>> {
  const ttl = options.cacheTtlMs ?? 0;
  const hit = ttl > 0 ? cache.get(url) : undefined;
  if (hit && Date.now() - hit.at < ttl) {
    return { data: hit.data as T, fetchedAt: new Date(hit.at).toISOString(), cached: true };
  }
  let pending = inFlight.get(url);
  if (!pending) {
    pending = attempt(url, options).finally(() => inFlight.delete(url));
    inFlight.set(url, pending);
  }
  const fresh = await pending;
  if (ttl > 0) {
    cache.delete(url);
    cache.set(url, fresh);
    if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value!);
  }
  return { data: fresh.data as T, fetchedAt: new Date(fresh.at).toISOString(), cached: false };
}
