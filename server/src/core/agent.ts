import type OpenAI from "openai";
import { addRedactionPatterns, redactionEnabled, redactText } from "./redact.js";
import { currentUser, demoUser, hasRole, runAs, type User } from "./auth.js";
import { APPROVED, CANCELLED, proposeAction, type ProposedAction } from "./actions.js";
import { config, limits } from "./config.js";
import { todayIn } from "./dates.js";
import type { Turn } from "./conversation.js";
import type { Domain } from "./domain.js";
import { createGuard, type GuardResult } from "./guard.js";
import { resolveModel, setAppName } from "./llm.js";
import { toFunctionTool } from "./tool.js";
import { toolsetFor } from "./toolset.js";
import { tracer, type TraceRefs } from "./tracing.js";

type Message = OpenAI.Chat.Completions.ChatCompletionMessageParam;

export interface AskResult {
  answer: string;
  model: string;
  toolCalls: ToolCallDetail[];
  /** Each model call: how long it took, its tokens and cost, and the tools it asked for. */
  steps: StepDetail[];
  iterations: number;
  stopReason: "answered" | "max_iterations" | "timeout" | "cancelled" | "off_topic" | "token_limit";
  usage: { promptTokens: number; completionTokens: number; costUsd: number | null };
  /** The topic guard's verdict, when the domain has one. */
  guard: Pick<GuardResult, "verdict" | "reason" | "ms"> | null;
  /** Ids of the documents the search tool returned, in order, without repeats. */
  retrieved: string[];
  /** Where each tracer recorded this question, so feedback can be attached to it. */
  traceRefs: TraceRefs;
  /** Actions the model proposed, waiting for the person to approve them (see actions.ts). */
  actions: ProposedAction[];
}

export interface ToolCallDetail {
  name: string;
  args: unknown;
  error?: string;
  /** The model step that asked for it. */
  step?: number;
  ms?: number;
  /** The start of what it returned, as JSON, for the web app's "How it worked" panel. */
  output?: string;
}

export interface StepDetail {
  step: number;
  ms: number;
  promptTokens: number;
  completionTokens: number;
  costUsd: number | null;
  /** The tools this step asked for, in order. None means it answered. */
  tools: string[];
}

/** How much of each tool's result the "How it worked" panel gets. */
const OUTPUT_PREVIEW_CHARS = 1_500;
const preview = (v: unknown) => {
  const s = JSON.stringify(v) ?? "";
  return s.length > OUTPUT_PREVIEW_CHARS ? `${s.slice(0, OUTPUT_PREVIEW_CHARS)}…` : s;
};

/** Proposed actions allowed per question, so a confused model can't fill the screen with cards. */
const MAX_ACTIONS = 3;

/** What the agent is doing, as it happens. The API streams these to the web app. */
export type AgentEvent =
  | { type: "start"; model: string }
  | { type: "step"; step: number }
  /** Part of the model's reply text. */
  | { type: "text"; delta: string }
  /** The text so far was only a lead-in to tool calls (e.g. "Let me check"), so drop it. */
  | { type: "text_discard" }
  | { type: "tool_start"; id: string; name: string; label: string | null; args: unknown }
  | { type: "tool_end"; id: string; name: string; ms: number; error?: string }
  /** The model proposed an action. Nothing has happened: it waits for the person to approve it. */
  | { type: "action"; action: ProposedAction }
  /** The topic guard stopped the question. The final answer is the domain's refusal. */
  | { type: "blocked"; verdict: GuardResult["verdict"]; reason: string };

export interface AskOptions {
  model?: string;
  /** Earlier turns of the conversation, oldest first, already checked (see conversation.ts). */
  history?: Turn[];
  /** Called with each event as it happens. */
  onEvent?: (event: AgentEvent) => void;
  /** Stops the run early, e.g. when the browser disconnects. */
  signal?: AbortSignal;
  /** Who's asking. Default: the domain's demo user. Tools see them as currentUser(). */
  user?: User;
}

export type Ask = (question: string, options?: AskOptions) => Promise<AskResult>;

// Explains actions that need approval, and the lines the server adds to an answer once one is decided.
const actionRules = `
Actions that need approval:
- Some tools only propose an action. The person sees it as a card below your answer, and approves or cancels it.
- In earlier answers, a line starting "${APPROVED}" was added by the system after the person approved the action:
  it was done, as that line says. "${CANCELLED}" means nothing was done. Trust these lines over what other tools
  show, because other systems can take a while to update, and don't propose the same action again.`;

const datePrefix = () =>
  `Today is ${new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" })} (${todayIn()}).\n\n`;

/**
 * The tool-calling loop for one domain. Each question is one LangSmith trace
 * (ask_<domain id>) with every model call and tool call nested inside it.
 */
export function createAgent(domain: Domain): Ask {
  setAppName(domain.name);
  addRedactionPatterns(domain.redact);
  // The domain's tools, plus the document search and handover tools if it has them, and their rules.
  const { tools, ragToolName, promptRules } = toolsetFor(domain);
  const hasActions = tools.some((t) => t.approval);
  const systemPrompt = domain.systemPrompt + promptRules + (hasActions ? `\n${actionRules}` : "");
  // Each user is offered only the tools their roles allow.
  const functionToolsFor = (user: User) => tools.filter((t) => hasRole(user, t.roles)).map(toFunctionTool);
  const guard = createGuard(domain);
  const labels = new Map(tools.filter((t) => t.label).map((t) => [t.name, t.label!]));

  // One traceable per tool, so each tool call shows under its own name. A tool
  // that needs approval doesn't run: the call becomes a proposal (see actions.ts).
  const runners = new Map(
    tools.map((tool) => [
      tool.name,
      tracer.trace(
        async (args: unknown, propose: (input: unknown) => ProposedAction): Promise<unknown> => {
          const user = currentUser();
          if (!hasRole(user, tool.roles)) throw new Error(`You don't have permission to use ${tool.name}.`);
          const input = tool.schema.parse(args);
          if (!tool.approval) return tool.run(input, { user });
          const refused = await tool.approval.check?.(input);
          if (refused) throw new Error(refused);
          const action = propose(input);
          return {
            status: "awaiting_approval",
            actionId: action.id,
            note:
              "Nothing has happened yet. The person sees this as a card below your answer, with Approve and Cancel " +
              "buttons. Tell them briefly what you've prepared and ask them to check it and approve it. Never say it's done.",
          };
        },
        { name: tool.name, kind: "tool", inputs: (args) => ({ args }) },
      ),
    ]),
  );
  const approvalTools = new Map(tools.filter((t) => t.approval).map((t) => [t.name, t]));

  async function ask(question: string, options: AskOptions = {}): Promise<AskResult> {
    const user = currentUser();
    const functionTools = functionToolsFor(user);
    const model = options.model ?? config.model();
    const llmModel = resolveModel(model);
    const emit = options.onEvent ?? (() => {});
    const started = Date.now();
    const deadline = started + limits.timeoutMs;
    const timeout = AbortSignal.timeout(limits.timeoutMs);
    // Aborted by the guard when it blocks the question.
    const blocked = new AbortController();
    const abort = AbortSignal.any([timeout, blocked.signal, ...(options.signal ? [options.signal] : [])]);
    const log = (msg: string) => console.log(`[ask ${((Date.now() - started) / 1000).toFixed(1)}s] ${msg}`);
    log(
      `${model}: ${(redactionEnabled() ? redactText(question) : question).slice(0, 80)}${options.history?.length ? ` (turn ${options.history.length + 1})` : ""}`,
    );

    // Earlier turns go in as plain question and answer pairs. Their tool calls aren't
    // replayed: the answers carry the facts, and it keeps follow-ups cheap.
    const history = options.history ?? [];
    const messages: Message[] = [
      { role: "system", content: datePrefix() + systemPrompt },
      ...history.flatMap((t): Message[] => [
        { role: "user", content: t.question },
        { role: "assistant", content: t.answer },
      ]),
      { role: "user", content: question },
    ];
    const result: AskResult = {
      answer: "",
      model,
      toolCalls: [],
      steps: [],
      iterations: 0,
      stopReason: "max_iterations",
      usage: { promptTokens: 0, completionTokens: 0, costUsd: null },
      guard: null,
      retrieved: [],
      traceRefs: tracer.currentRefs(),
      actions: [],
    };
    const propose = (name: string) => (input: unknown) => {
      if (result.actions.length >= MAX_ACTIONS) throw new Error(`Only ${MAX_ACTIONS} actions can be proposed at once`);
      const action = proposeAction(domain.id, approvalTools.get(name)!, input, result.traceRefs, user.id);
      result.actions.push(action);
      emit({ type: "action", action });
      return action;
    };
    emit({ type: "start", model });

    // The topic guard runs alongside the first model call, so it adds almost no
    // delay. Until it passes the question, reply text is held back, and no tool
    // runs. If it blocks the question, the model call is stopped.
    let verdict: GuardResult | null = null;
    let held: string[] = [];
    const say = (delta: string) => (guard && !verdict ? held.push(delta) : emit({ type: "text", delta }));
    const guarding = guard?.(question, abort, options.history)
      .then((g) => {
        verdict = g;
        result.guard = { verdict: g.verdict, reason: g.reason, ms: g.ms };
        result.usage.promptTokens += g.usage.promptTokens;
        result.usage.completionTokens += g.usage.completionTokens;
        if (g.usage.costUsd != null) result.usage.costUsd = (result.usage.costUsd ?? 0) + g.usage.costUsd;
        log(`guard: ${g.verdict} (${g.reason}) in ${g.ms}ms`);
        if (!g.allowed) blocked.abort();
        else for (const delta of held.splice(0)) emit({ type: "text", delta });
      })
      .catch(() => {});
    const isBlocked = () => verdict !== null && !(verdict as GuardResult).allowed;

    while (result.iterations < limits.maxIterations) {
      if (Date.now() > deadline) {
        result.stopReason = "timeout";
        break;
      }
      result.iterations++;

      log(`step ${result.iterations}: calling model`);
      emit({ type: "step", step: result.iterations });

      // Stream the reply, gathering text and tool calls as they arrive.
      const stepStarted = Date.now();
      const stepUsage = { promptTokens: 0, completionTokens: 0, costUsd: null as number | null };
      let content = "";
      const pending: { id: string; name: string; args: string }[] = [];
      try {
        const stream = await llmModel.client.chat.completions.create(
          {
            ...llmModel.requestOptions,
            model: llmModel.model,
            messages,
            tools: functionTools,
            tool_choice: "auto",
            max_tokens: limits.maxOutputTokens,
            temperature: 0,
            stream: true,
            ...(llmModel.provider.streamUsage && { stream_options: { include_usage: true } }),
          },
          { signal: abort },
        );
        for await (const chunk of stream) {
          const usage = chunk.usage as (OpenAI.CompletionUsage & { cost?: number }) | null | undefined;
          if (usage) {
            result.usage.promptTokens += usage.prompt_tokens ?? 0;
            result.usage.completionTokens += usage.completion_tokens ?? 0;
            if (typeof usage.cost === "number") result.usage.costUsd = (result.usage.costUsd ?? 0) + usage.cost;
            stepUsage.promptTokens += usage.prompt_tokens ?? 0;
            stepUsage.completionTokens += usage.completion_tokens ?? 0;
            if (typeof usage.cost === "number") stepUsage.costUsd = (stepUsage.costUsd ?? 0) + usage.cost;
          }
          const delta = chunk.choices[0]?.delta;
          if (!delta) continue;
          if (delta.content) {
            content += delta.content;
            say(delta.content);
          }
          for (const part of delta.tool_calls ?? []) {
            const call = (pending[part.index] ??= { id: "", name: "", args: "" });
            if (part.id) call.id = part.id;
            if (part.function?.name && !call.name) call.name = part.function.name;
            if (part.function?.arguments) call.args += part.function.arguments;
          }
        }
      } catch (err) {
        if (blocked.signal.aborted) break;
        if (abort.aborted) {
          const cancelled = options.signal?.aborted ?? false;
          log(cancelled ? "cancelled by the caller" : "timed out waiting for the model");
          result.stopReason = cancelled ? "cancelled" : "timeout";
          break;
        }
        throw err;
      }

      const calls = pending.filter(Boolean).map((c, i) => ({ ...c, id: c.id || `call_${result.iterations}_${i}` }));
      result.steps.push({
        step: result.iterations,
        ms: Date.now() - stepStarted,
        ...stepUsage,
        tools: calls.map((c) => c.name),
      });
      messages.push({
        role: "assistant",
        content: content || null,
        ...(calls.length && {
          tool_calls: calls.map((c) => ({
            id: c.id,
            type: "function" as const,
            function: { name: c.name, arguments: c.args || "{}" },
          })),
        }),
      });

      // Nothing runs, and nothing more is shown, until the guard has decided.
      if (guarding && !verdict) await guarding;
      if (isBlocked()) break;

      // Another step would only add to a question that has already used its token allowance.
      const used = result.usage.promptTokens + result.usage.completionTokens;
      if (pending.length && used > limits.maxTokensPerQuestion) {
        log(`stopped: ${used} tokens is over the ${limits.maxTokensPerQuestion} limit`);
        if (content) emit({ type: "text_discard" });
        result.stopReason = "token_limit";
        break;
      }

      log(`step ${result.iterations}: ${calls.length ? `tools ${calls.map((c) => c.name).join(", ")}` : "answered"}`);
      if (calls.length === 0) {
        result.answer = content.trim();
        result.stopReason = "answered";
        break;
      }
      if (content) {
        held = [];
        emit({ type: "text_discard" });
      }

      for (const call of calls) {
        let args: unknown = {};
        let output: unknown;
        let error: string | undefined;
        const toolStarted = Date.now();
        try {
          args = JSON.parse(call.args || "{}");
          const runner = runners.get(call.name);
          emit({ type: "tool_start", id: call.id, name: call.name, label: labels.get(call.name) ?? null, args });
          if (!runner) throw new Error(`Unknown tool: ${call.name}`);
          output = await runner(args, propose(call.name));
          if (call.name === ragToolName) {
            for (const r of (output as { results?: { docId: string }[] }).results ?? []) {
              if (!result.retrieved.includes(r.docId)) result.retrieved.push(r.docId);
            }
          }
          log(`  ${call.name} done in ${Date.now() - toolStarted}ms`);
        } catch (err) {
          // Hand errors back to the model so it can fix its arguments.
          error = err instanceof Error ? err.message : String(err);
          output = { error };
        }
        emit({
          type: "tool_end",
          id: call.id,
          name: call.name,
          ms: Date.now() - toolStarted,
          ...(error ? { error } : {}),
        });
        result.toolCalls.push({
          name: call.name,
          args,
          ...(error ? { error } : {}),
          step: result.iterations,
          ms: Date.now() - toolStarted,
          output: preview(output),
        });
        messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(output) });
      }
    }

    if (guarding && !verdict) await guarding;
    if (isBlocked()) {
      const g = verdict as unknown as GuardResult;
      result.answer = domain.guard!.refusal;
      result.stopReason = "off_topic";
      emit({ type: "text_discard" });
      emit({ type: "blocked", verdict: g.verdict, reason: g.reason });
    }

    if (!result.answer) {
      result.answer =
        result.stopReason === "timeout"
          ? "Sorry, the model took too long to answer. Try again, or pick another model."
          : result.stopReason === "cancelled"
            ? "Cancelled."
            : result.stopReason === "token_limit"
              ? "Sorry, that question needed more work than this assistant allows. Try asking something narrower."
              : "Sorry, I couldn't finish answering that one. Try asking a narrower question.";
    }
    log(`finished: ${result.stopReason}`);
    return result;
  }

  const traced = tracer.trace(ask, {
    name: `ask_${domain.id}`,
    kind: "chain",
    metadata: { domain: domain.id },
    // Record the question, model and user, not the callback and abort signal.
    inputs: (question, options) => ({
      question,
      model: options?.model ?? config.model(),
      user: currentUser().id,
      ...(options?.history?.length && { history: options.history }),
    }),
  });
  // Everything for the question, tools included, runs as the user.
  return (question, options = {}) => runAs(options.user ?? demoUser(domain.demoUser), () => traced(question, options));
}
