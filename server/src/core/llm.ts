import OpenAI from "openai";
import { limits } from "./config.js";
import { parseModelRef, type Provider } from "./providers.js";
import { tracer } from "./tracing.js";

const clients = new Map<string, OpenAI>();
let appName = "AI Feature Starter";

/** Sets the app name some providers show in their dashboards. Call before the first model call. */
export function setAppName(name: string) {
  appName = name;
}

/**
 * An OpenAI SDK client for a provider, wrapped by the tracer so every
 * completion is traced with its messages, tool calls, tokens and latency.
 * One client per provider, made on first use.
 */
function clientFor(provider: Provider): OpenAI {
  let client = clients.get(provider.id);
  if (!client) {
    client = tracer.wrapClient(
      new OpenAI({
        baseURL: provider.baseURL(),
        apiKey: provider.apiKey(),
        // The SDK default is 10 minutes with 2 retries; fail fast instead.
        timeout: limits.requestTimeoutMs,
        maxRetries: 1,
        defaultHeaders: provider.headers?.(appName),
      }),
      { provider: provider.id },
    );
    clients.set(provider.id, client);
  }
  return client;
}

export interface ResolvedModel {
  /** The reference as configured, e.g. "ollama:qwen3". */
  ref: string;
  /** The name the provider knows the model by, e.g. "qwen3". */
  model: string;
  provider: Provider;
  client: OpenAI;
  /** Fields to spread into every request body, e.g. data-retention routing. */
  requestOptions: Record<string, unknown>;
}

/** The client and model name for a model reference ("provider:model", or a name on the default provider). */
export function resolveModel(ref: string): ResolvedModel {
  const { provider, model } = parseModelRef(ref);
  return { ref, model, provider, client: clientFor(provider), requestOptions: provider.requestOptions?.() ?? {} };
}
