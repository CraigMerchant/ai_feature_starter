import { required } from "./config.js";

/**
 * A model provider with an OpenAI-compatible Chat Completions API. Every
 * provider here is reached with the same OpenAI SDK client: only the base URL,
 * key, headers and a few request options differ.
 *
 * To add one, add an entry below. Its settings are read only when a model on
 * it is used, so you only need keys for the providers you use.
 */
export interface Provider {
  id: string;
  name: string;
  baseURL: () => string;
  apiKey: () => string;
  headers?: (appName: string) => Record<string, string>;
  /** Extra fields for every request body, such as OpenRouter's data-retention routing. */
  requestOptions?: () => Record<string, unknown> | undefined;
  /** Whether responses include a cost (only OpenRouter does). Otherwise cost is reported as unknown. */
  reportsCost: boolean;
  /** Whether to ask for token usage at the end of a stream (stream_options.include_usage). */
  streamUsage: boolean;
}

const env = (name: string) => process.env[name]?.trim() || undefined;
const trimSlash = (url: string) => url.replace(/\/+$/, "");

export const providers: Record<string, Provider> = {
  openrouter: {
    id: "openrouter",
    name: "OpenRouter",
    baseURL: () => "https://openrouter.ai/api/v1",
    apiKey: () => required("OPENROUTER_API_KEY"),
    headers: (appName) => ({ "X-Title": appName }),
    // OPENROUTER_DATA_COLLECTION=deny skips providers that may store or train on prompts;
    // OPENROUTER_ZDR=true allows only Zero Data Retention endpoints.
    requestOptions: () => {
      const dataCollection = env("OPENROUTER_DATA_COLLECTION");
      const zdr = env("OPENROUTER_ZDR")?.toLowerCase() === "true";
      if (!dataCollection && !zdr) return undefined;
      return { provider: { ...(dataCollection && { data_collection: dataCollection }), ...(zdr && { zdr: true }) } };
    },
    reportsCost: true,
    streamUsage: true,
  },
  openai: {
    id: "openai",
    name: "OpenAI",
    baseURL: () => trimSlash(env("OPENAI_BASE_URL") ?? "https://api.openai.com/v1"),
    apiKey: () => required("OPENAI_API_KEY"),
    reportsCost: false,
    streamUsage: true,
  },
  azure: {
    id: "azure",
    name: "Azure OpenAI",
    // The v1 API: https://<resource>.openai.azure.com/openai/v1/. The model is your deployment name.
    baseURL: () => `${trimSlash(required("AZURE_OPENAI_ENDPOINT"))}/openai/v1/`,
    apiKey: () => required("AZURE_OPENAI_API_KEY"),
    reportsCost: false,
    streamUsage: true,
  },
  bedrock: {
    id: "bedrock",
    name: "Amazon Bedrock",
    // The bedrock-mantle endpoint, with an Amazon Bedrock API key. The model is a Bedrock model ID.
    baseURL: () => `https://bedrock-mantle.${required("AWS_REGION")}.api.aws/v1`,
    apiKey: () => env("BEDROCK_API_KEY") ?? required("AWS_BEARER_TOKEN_BEDROCK"),
    reportsCost: false,
    streamUsage: true,
  },
  ollama: {
    id: "ollama",
    name: "Ollama",
    baseURL: () => trimSlash(env("OLLAMA_BASE_URL") ?? "http://localhost:11434/v1"),
    apiKey: () => "ollama", // required by the SDK, ignored by Ollama
    reportsCost: false,
    streamUsage: true,
  },
  custom: {
    id: "custom",
    name: "OpenAI-compatible server",
    // vLLM, LM Studio, LiteLLM or any other server with an OpenAI-compatible API.
    baseURL: () => trimSlash(required("CUSTOM_BASE_URL")),
    apiKey: () => env("CUSTOM_API_KEY") ?? "none",
    reportsCost: false,
    streamUsage: env("CUSTOM_STREAM_USAGE")?.toLowerCase() !== "false",
  },
};

export const providerIds = Object.keys(providers);

/** The provider for model names without a prefix (PROVIDER, default openrouter). */
export function defaultProvider(): Provider {
  const id = env("PROVIDER") ?? "openrouter";
  const provider = providers[id];
  if (!provider) throw new Error(`Unknown PROVIDER "${id}". Known: ${providerIds.join(", ")}`);
  return provider;
}

/**
 * Splits a model reference into its provider and model name.
 *   "ollama:qwen3"                 -> Ollama, "qwen3"
 *   "deepseek/deepseek-v4.1-flash" -> the default provider, unchanged
 * Only a known provider id counts as a prefix, so OpenRouter names with a
 * colon, like "vendor/model:free", are left alone.
 */
export function parseModelRef(ref: string): { provider: Provider; model: string } {
  const colon = ref.indexOf(":");
  const prefix = colon > 0 ? ref.slice(0, colon) : "";
  if (prefix && providers[prefix]) return { provider: providers[prefix], model: ref.slice(colon + 1) };
  return { provider: defaultProvider(), model: ref };
}
