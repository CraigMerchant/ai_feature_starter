// Settings the core needs, whatever the domain. A domain reads its own
// settings (database URL and the like) in its own config file.

export function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is not set. See .env.example.`);
  return value;
}

/**
 * Models used when .env doesn't name one, while the default provider is
 * OpenRouter: cheap open-weight models with tool calling, picked in December
 * 2026. The judge is deliberately not one of the models being compared, so no
 * model grades its own answers.
 *
 * With another PROVIDER there are no defaults beyond MODEL, so nothing is ever
 * sent to OpenRouter unless you ask for it.
 */
export const MODEL_DEFAULTS = {
  model: "deepseek/deepseek-v4.1-flash-1017",
  evalModels: [
    "deepseek/deepseek-v4.1-flash-1017",
    "z-ai/glm-5.3-flash",
    "minimax/minimax-m3.1-flash",
    "xiaomi/mimo-v2.6-flash",
  ],
  judgeModel: "z-ai/glm-5.3",
  guardModel: "z-ai/glm-5.3-flash",
  /** For RAG. 512 dimensions keeps indexes small with little loss in quality. */
  embeddingModel: "openai/text-embedding-3-small",
  embeddingDimensions: 512,
};

const optional = (name: string) => process.env[name]?.trim() || undefined;
const onOpenRouter = () => (optional("PROVIDER") ?? "openrouter") === "openrouter";

const list = (value: string | undefined) =>
  (value ?? "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);

export const config = {
  /** Which domain to run: a folder under src/domains. */
  domain: () => process.env.DOMAIN?.trim() || "shop",
  /**
   * The domains the API serves. DOMAINS=a,b,c serves several (for a demo), the
   * first being the default; otherwise just DOMAIN. The CLI, evals and
   * rag:index always use DOMAIN.
   */
  domains: () => {
    const many = list(process.env.DOMAINS);
    return many.length ? [...new Set(many)] : [config.domain()];
  },
  /**
   * The model that answers questions: "provider:model" (e.g. "ollama:qwen3"),
   * or a model name on the default PROVIDER.
   */
  model: (): string => {
    const model = optional("MODEL");
    if (model) return model;
    if (onOpenRouter()) return MODEL_DEFAULTS.model;
    throw new Error(`MODEL is not set. With PROVIDER=${optional("PROVIDER")} there is no default model.`);
  },
  /** The models `npm run eval` compares. */
  evalModels: (): string[] => {
    const models = list(process.env.EVAL_MODELS);
    if (models.length) return models;
    return onOpenRouter() ? MODEL_DEFAULTS.evalModels : [config.model()];
  },
  /** Models the API lets callers pick: MODEL first, then EVAL_MODELS. */
  allowedModels: () => [...new Set([config.model(), ...config.evalModels()])],
  /** The model that grades judged eval cases. */
  judgeModel: (): string => optional("JUDGE_MODEL") ?? (onOpenRouter() ? MODEL_DEFAULTS.judgeModel : config.model()),
  /** The model for the topic guard: small and fast is fine. */
  guardModel: (): string => optional("GUARD_MODEL") ?? (onOpenRouter() ? MODEL_DEFAULTS.guardModel : config.model()),
  /** The embedding model for RAG. Changing it means rebuilding indexes (npm run rag:index). */
  embeddingModel: (): string => {
    const model = optional("EMBEDDING_MODEL");
    if (model) return model;
    if (onOpenRouter()) return MODEL_DEFAULTS.embeddingModel;
    throw new Error(`EMBEDDING_MODEL is not set. With PROVIDER=${optional("PROVIDER")} there is no default.`);
  },
  /** Vector size to ask for, for models that support it. Unset for other models unless EMBEDDING_DIMENSIONS is set. */
  embeddingDimensions: (): number | undefined => {
    const dims = Number(optional("EMBEDDING_DIMENSIONS"));
    if (dims > 0) return dims;
    return optional("EMBEDDING_MODEL") ? undefined : MODEL_DEFAULTS.embeddingDimensions;
  },
  /** GUARD=off turns the topic guard off for every domain. */
  guardEnabled: () => (process.env.GUARD ?? "on").trim().toLowerCase() !== "off",
  port: Number(process.env.PORT) || 4100,
  corsOrigins: list(process.env.CORS_ORIGINS || "http://localhost:5175"),
  /** A built web app (client/dist) for the API to serve too, so one process hosts both. */
  webDir: () => optional("WEB_DIR"),
  /** Build a domain's document index at start-up if it's missing (RAG_INDEX_ON_START=false turns this off). */
  ragIndexOnStart: () => (optional("RAG_INDEX_ON_START") ?? "true").toLowerCase() !== "false",
  /** Questions per IP per 15 minutes. */
  rateLimit: Number(process.env.ASK_RATE_LIMIT) || 20,
  /**
   * Express's "trust proxy": how many proxies sit in front of the server, so the
   * rate limit sees each visitor's real IP instead of the proxy's. Set it to 1
   * on most platforms (Railway, Render, Fly, Cloud Run, Azure Container Apps).
   */
  trustProxy: (): boolean | number | string => {
    const v = optional("TRUST_PROXY");
    if (!v) return false;
    if (/^\d+$/.test(v)) return Number(v);
    if (v === "true" || v === "false") return v === "true";
    return v; // e.g. "loopback, 10.0.0.0/8"
  },
  /** Stop answering for the rest of the UTC day once questions have cost this much (OpenRouter reports cost). */
  dailyBudgetUsd: (): number | null => {
    const v = Number(optional("DAILY_BUDGET_USD"));
    return v > 0 ? v : null;
  },
  /** Stop answering for the rest of the UTC day after this many questions. Works with any provider. */
  dailyQuestionLimit: (): number | null => {
    const v = Number(optional("DAILY_QUESTION_LIMIT"));
    return v > 0 ? v : null;
  },
  /** Questions answered at once; more get "busy, try again". 0 means no limit. */
  maxConcurrentQuestions: (): number => {
    const v = optional("MAX_CONCURRENT_QUESTIONS");
    return v == null ? 5 : Math.max(0, Number(v) || 0);
  },
  /**
   * A line the web app shows under the question box. Defaults to a privacy note
   * when tracing is on, since traces hold what people type. NOTICE= (empty) hides it.
   */
  /** Whether answers include each tool's result, for the web app's "How it worked" panel. STEP_DETAILS=off leaves them out. */
  stepDetails: () => (process.env.STEP_DETAILS ?? "on").trim().toLowerCase() !== "off",
  notice: (): string | null => {
    if (process.env.NOTICE !== undefined) return process.env.NOTICE.trim() || null;
    return process.env.LANGSMITH_TRACING === "true"
      ? "Questions are logged to improve this demo. Please don't enter personal information."
      : null;
  },
};

// Caps for one question, so a model that loops can't run up a bill.
export const limits = {
  maxIterations: 8,
  maxOutputTokens: 1500,
  /**
   * All tokens for one question, input and output, across every step. The input
   * grows with each step (tool results go back to the model), so this stops a
   * broad or looping question from getting expensive. MAX_TOKENS_PER_QUESTION overrides it.
   */
  maxTokensPerQuestion: Number(process.env.MAX_TOKENS_PER_QUESTION) || 40_000,
  timeoutMs: 60_000,
  /** One model call, including the SDK's retry. */
  requestTimeoutMs: 30_000,
};
