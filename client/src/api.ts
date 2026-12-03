// Where the API is. Empty (the default) means this app's own address: in development, Vite passes /api on to
// the API (vite.config.ts), and in the Docker image, the API serves this app. Set VITE_API_URL when the API is
// somewhere else, e.g. the web app on Netlify and the API on another host.
const API_URL = (import.meta.env.VITE_API_URL ?? "").replace(/\/$/, "");

/**
 * The domain in the page's own URL (?domain=funds), if any. It's sent with
 * every request, so a link can open a particular example on a demo server.
 */
export const pageDomain = new URLSearchParams(window.location.search).get("domain") ?? undefined;

/**
 * Where the API's access token comes from, when the server runs with sign-in
 * (AUTH=jwt). Call setAccessToken from your sign-in code (MSAL, Auth0, Okta…)
 * with a function that returns a current token. With no sign-in, leave it.
 */
let getAccessToken: () => string | null | Promise<string | null> = () => null;
export const setAccessToken = (fn: typeof getAccessToken) => {
  getAccessToken = fn;
};
const authHeaders = async (): Promise<Record<string, string>> => {
  const token = await getAccessToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
};

const withDomain = (path: string) =>
  pageDomain ? `${path}${path.includes("?") ? "&" : "?"}domain=${encodeURIComponent(pageDomain)}` : path;

/** One tool call, as the "How it worked" panel shows it. */
export interface ToolCallDetail {
  name: string;
  args: unknown;
  error?: string;
  step?: number;
  ms?: number;
  /** The start of what the tool returned, as JSON. Left out when the server runs with STEP_DETAILS=off. */
  output?: string;
}

export interface StepDetail {
  step: number;
  ms: number;
  promptTokens: number;
  completionTokens: number;
  costUsd: number | null;
  tools: string[];
}

export interface AskResponse {
  answer: string;
  model: string;
  toolCalls: ToolCallDetail[];
  steps: StepDetail[];
  retrieved: string[];
  iterations: number;
  stopReason: "answered" | "max_iterations" | "timeout" | "cancelled" | "off_topic" | "token_limit";
  usage: { promptTokens: number; completionTokens: number; costUsd: number | null };
  guard: { verdict: "on_topic" | "off_topic" | "injection"; reason: string; ms: number } | null;
  latencyMs: number;
  /** Send this back with the turn when asking a follow-up. */
  signature: string;
  /** Present when the server records feedback: send it back to rate this answer. */
  feedback?: { refs: Record<string, Record<string, string>>; token: string };
  /** Actions the assistant proposed. Nothing happens until the person approves one. */
  actions: ProposedAction[];
  /** Set by the web app when an action's outcome is added to the answer: the answer as given, for rating it. */
  ratedAnswer?: string;
}

/** An action waiting for approval, as the server proposed and signed it. */
export interface ProposedAction {
  id: string;
  tool: string;
  title: string;
  details: Record<string, string>;
  input: unknown;
  expiresAt: number;
  refs: Record<string, Record<string, string>>;
  userId: string;
  token: string;
}

export type ActionOutcome =
  | { status: "done"; message: string; turn?: { answer: string; signature: string } }
  | { status: "cancelled"; turn?: { answer: string; signature: string } }
  | { status: "failed"; error: string };

/**
 * Approves or cancels a proposed action. The turn it came from goes too, so the
 * server can sign an updated answer that says what happened, for follow-ups.
 */
export const decideAction = (action: ProposedAction, approve: boolean, turn: HistoryTurn) =>
  request<ActionOutcome>("/api/actions", {
    method: "POST",
    body: JSON.stringify({
      action: {
        id: action.id,
        tool: action.tool,
        input: action.input,
        expiresAt: action.expiresAt,
        refs: action.refs,
        userId: action.userId,
        token: action.token,
      },
      approve,
      turn,
    }),
  });

/** How the current domain wants to be presented, plus the models it may use. */
export interface AppConfig {
  domain: string;
  title: string;
  subtitle: string;
  placeholder: string;
  examples: string[];
  /** A line to show under the question box, such as a privacy note. */
  notice: string | null;
  /** Whether answers can be rated. */
  feedback: boolean;
  /** Who the server is answering as: the signed-in user, or the domain's demo user. */
  user: { id: string; name: string; demo: boolean } | null;
  /** Tasks this domain offers next to the chat: one input in, a typed result out. */
  tasks: TaskInfo[];
  defaultModel: string;
  models: string[];
}

export interface TaskInfo {
  id: string;
  name: string;
  description: string;
  inputLabel: string;
  placeholder: string;
  examples: { label: string; input: string }[];
  /** Labels for the result's fields, in display order. */
  fieldLabels?: Record<string, string>;
  maxInputChars: number;
}

export interface TaskResponse {
  output: Record<string, unknown> | null;
  model: string;
  stopReason: "done" | "invalid_output" | "max_iterations" | "timeout" | "cancelled" | "token_limit";
  issues: string[];
  toolCalls: ToolCallDetail[];
  iterations: number;
  usage: { promptTokens: number; completionTokens: number; costUsd: number | null };
  latencyMs: number;
}

export type TaskEvent =
  | { type: "step"; step: number }
  | { type: "tool_start"; id: string; name: string; label: string | null; args: unknown }
  | { type: "tool_end"; id: string; name: string; ms: number; error?: string };

/** Runs a task and calls onEvent as it works. Resolves with the result. */
export async function runTaskStream(
  taskId: string,
  input: string,
  model: string | undefined,
  onEvent: (event: TaskEvent) => void,
  signal?: AbortSignal,
): Promise<TaskResponse> {
  const timeout = AbortSignal.timeout(TASK_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`${API_URL}${withDomain(`/api/tasks/${encodeURIComponent(taskId)}/stream`)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(await authHeaders()) },
      body: JSON.stringify({ input, model }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new ApiError("Can't reach the API. Is the server running?", "network_error");
  }
  if (!res.ok || !res.body) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(body.error ?? `Request failed (${res.status})`, body.code ?? "http_error");
  }
  let result: TaskResponse | null = null;
  await readEvents(res.body, (type, payload) => {
    if (type === "done") result = payload as unknown as TaskResponse;
    else if (type === "error")
      throw new ApiError(String(payload.error ?? "Something went wrong."), String(payload.code ?? "stream_error"));
    else onEvent(payload as TaskEvent);
  });
  if (!result) throw new ApiError("The server ended early.", "incomplete");
  return result;
}

/** Reads server-sent events: each has an "event:" and a "data:" line, and ends with a blank line. */
async function readEvents(body: ReadableStream, onEvent: (type: string, payload: Record<string, unknown>) => void) {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let end: number;
    while ((end = buffer.indexOf("\n\n")) >= 0) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const type = /^event: (.+)$/m.exec(block)?.[1];
      const data = /^data: (.+)$/m.exec(block)?.[1];
      if (type && data) onEvent(type, JSON.parse(data));
    }
  }
}

// A trip plan can take a couple of minutes; the server stops it at its own limit.
const TASK_TIMEOUT_MS = 200_000;

/** Runs one of the domain's tasks on one input. */
export const runTask = (taskId: string, input: string, model?: string, signal?: AbortSignal) =>
  request<TaskResponse>(`/api/tasks/${encodeURIComponent(taskId)}`, {
    method: "POST",
    body: JSON.stringify({ input, model }),
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(ASK_TIMEOUT_MS)])
      : AbortSignal.timeout(ASK_TIMEOUT_MS),
  });

export class ApiError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${withDomain(path)}`, {
      ...init,
      headers: { "Content-Type": "application/json", ...(await authHeaders()), ...init?.headers },
    });
  } catch (err) {
    if (init?.signal?.aborted) throw err;
    throw new ApiError(
      `Can't reach the API${API_URL ? ` at ${API_URL}` : ""}. Is the server running?`,
      "network_error",
    );
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(body.error ?? `Request failed (${res.status})`, body.code ?? "http_error");
  return body as T;
}

export const getConfig = () => request<AppConfig>("/api/config");

/** Rates an answer: 1 for thumbs up, 0 for thumbs down, with an optional comment. */
export const sendFeedback = (question: string, result: AskResponse, score: 0 | 1, comment?: string) =>
  request<{ ok: boolean }>("/api/feedback", {
    method: "POST",
    body: JSON.stringify({
      question,
      answer: result.ratedAnswer ?? result.answer,
      model: result.model,
      refs: result.feedback!.refs,
      token: result.feedback!.token,
      score,
      ...(comment?.trim() && { comment: comment.trim() }),
    }),
  });

/** The domains the server hosts. More than one only when it runs with DOMAINS (a demo). */
export interface DomainList {
  default: string;
  domains: {
    id: string;
    name: string;
    title: string;
    /** One line on the pattern it shows. */
    pattern: string | null;
    /** Example questions to try. */
    examples: string[];
    tasks: { id: string; name: string }[];
  }[];
}
export const getDomains = () => request<DomainList>("/api/domains");

// The server gives up after about 60 seconds; this is a backstop in case it never replies.
const ASK_TIMEOUT_MS = 90_000;

export async function ask(question: string, model?: string, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(ASK_TIMEOUT_MS);
  try {
    return await request<AskResponse>("/api/ask", {
      method: "POST",
      body: JSON.stringify({ question, model }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch (err) {
    if (timeout.aborted && !signal?.aborted) {
      throw new ApiError("The server didn't reply in time. Check the server terminal for errors.", "timeout");
    }
    throw err;
  }
}

/** Events from /api/ask/stream, as the server's AgentEvent plus done and error. */
export type StreamEvent =
  | { type: "start"; model: string }
  | { type: "step"; step: number }
  | { type: "text"; delta: string }
  | { type: "text_discard" }
  | { type: "tool_start"; id: string; name: string; label: string | null; args: unknown }
  | { type: "tool_end"; id: string; name: string; ms: number; error?: string }
  | { type: "blocked"; verdict: string; reason: string }
  | { type: "action"; action: ProposedAction }
  | { type: "done"; result: AskResponse }
  | { type: "error"; error: string; code: string };

/**
 * Asks a question and calls onEvent for each event as it arrives. Resolves
 * with the final result. Uses fetch rather than EventSource, which can't POST.
 */
/** An earlier turn of the conversation, as the API answered it. */
export interface HistoryTurn {
  question: string;
  answer: string;
  signature: string;
}

export async function askStream(
  question: string,
  options: { model?: string; history?: HistoryTurn[] },
  onEvent: (event: StreamEvent) => void,
  signal?: AbortSignal,
): Promise<AskResponse> {
  const timeout = AbortSignal.timeout(ASK_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`${API_URL}${withDomain("/api/ask/stream")}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(await authHeaders()) },
      body: JSON.stringify({ question, model: options.model, history: options.history ?? [] }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    if (timeout.aborted) throw new ApiError("The server didn't reply in time.", "timeout");
    throw new ApiError(
      `Can't reach the API${API_URL ? ` at ${API_URL}` : ""}. Is the server running?`,
      "network_error",
    );
  }
  // Errors before the stream starts (bad input, rate limit) come back as JSON.
  if (!res.ok || !res.body) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(body.error ?? `Request failed (${res.status})`, body.code ?? "http_error");
  }

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  let result: AskResponse | null = null;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      // Events are separated by a blank line; each has "event:" and "data:" lines.
      let end: number;
      while ((end = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const type = /^event: (.+)$/m.exec(block)?.[1];
        const data = /^data: (.+)$/m.exec(block)?.[1];
        if (!type || !data) continue; // a heartbeat comment
        const payload = JSON.parse(data);
        if (type === "done") {
          result = payload as AskResponse;
          onEvent({ type: "done", result });
        } else if (type === "error") {
          throw new ApiError(payload.error ?? "Something went wrong.", payload.code ?? "stream_error");
        } else {
          onEvent(payload as StreamEvent);
        }
      }
    }
  } catch (err) {
    if (err instanceof ApiError || signal?.aborted) throw err;
    if (timeout.aborted) throw new ApiError("The server didn't reply in time.", "timeout");
    throw new ApiError("The connection to the server dropped.", "network_error");
  }
  if (!result) throw new ApiError("The server ended the answer early.", "incomplete");
  return result;
}
