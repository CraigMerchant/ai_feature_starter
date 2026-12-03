import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { decideAction } from "../actions.js";
import { demoUser, type User } from "../auth.js";
import type { Ask } from "../agent.js";
import { config } from "../config.js";
import { acceptHistory, signTurn } from "../conversation.js";
import { feedbackEnabled, feedbackToken, recordFeedback } from "../feedback.js";
import type { Domain } from "../domain.js";
import { createTaskRunner, maxTaskInput, type RunTask } from "../task.js";
import { toolsetFor } from "../toolset.js";
import { DailyBudget } from "./budget.js";

/** A domain the API serves, with its agent. */
export interface HostedDomain {
  domain: Domain;
  ask: Ask;
  /** Runners for the domain's tasks, by task id. Any not given are created from the domain. */
  tasks?: Record<string, RunTask>;
}

const TaskBody = z.object({
  input: z.string().trim().min(10, "Paste a little more text"),
  model: z.string().optional(),
});

const FeedbackBody = z.object({
  question: z.string().max(500),
  answer: z.string().max(20_000),
  model: z.string().max(200),
  refs: z.record(z.string(), z.record(z.string(), z.string())),
  token: z.string().max(100),
  score: z.union([z.literal(0), z.literal(1)]),
  comment: z.string().max(1_000).optional(),
});

const ActionBody = z.object({
  action: z.object({
    id: z.string().max(100),
    tool: z.string().max(100),
    input: z.unknown(),
    expiresAt: z.number(),
    refs: z.record(z.string(), z.record(z.string(), z.string())),
    userId: z.string().max(200),
    token: z.string().max(100),
  }),
  approve: z.boolean(),
  turn: z
    .object({ question: z.string().max(500), answer: z.string().max(20_000), signature: z.string().max(100) })
    .optional(),
});

const AskBody = z.object({
  question: z.string().trim().min(2, "Ask a slightly longer question").max(500, "Keep questions under 500 characters"),
  model: z.string().optional(),
  /** Earlier turns, oldest first, each with the signature its answer came with. */
  history: z
    .array(z.object({ question: z.string().max(500), answer: z.string().max(20_000), signature: z.string().max(100) }))
    .max(50)
    .default([]),
});

/**
 * The API routes. With one domain, every request goes to it. With several
 * (DOMAINS), a request picks one with ?domain=<id>, and goes to the first
 * when it doesn't say.
 */
export function createRoutes(hosted: HostedDomain[]): Router {
  const router = Router();
  const byId = new Map(hosted.map((h) => [h.domain.id, h]));
  const taskRunners = new Map(
    hosted.map((h) => [
      h.domain.id,
      new Map(
        (h.domain.tasks ?? []).map((t) => [t.id, { spec: t, run: h.tasks?.[t.id] ?? createTaskRunner(h.domain, t) }]),
      ),
    ]),
  );
  const budget = new DailyBudget();
  let active = 0;

  /**
   * Checks the daily limits and how many questions are running, before any
   * model is called. Sends a 503 and returns false when the question can't run.
   */
  function admit(res: Response): boolean {
    const exhausted = budget.exhausted();
    if (exhausted) {
      res.status(503).json({
        error: "This demo has used today's allowance. Please try again tomorrow.",
        code: exhausted === "budget" ? "daily_budget_reached" : "daily_limit_reached",
      });
      return false;
    }
    const max = config.maxConcurrentQuestions();
    if (max > 0 && active >= max) {
      res
        .set("Retry-After", "10")
        .status(503)
        .json({ error: "The demo is busy. Please try again in a moment.", code: "busy" });
      return false;
    }
    return true;
  }

  /** A result as the API sends it: without tools' results when STEP_DETAILS=off. */
  const shown = <T extends { toolCalls: { output?: string }[] }>(result: T): T =>
    config.stepDetails() ? result : { ...result, toolCalls: result.toolCalls.map(({ output: _o, ...c }) => c) };

  /** Who the request is for: the signed-in user (AUTH=jwt), or the domain's demo user. */
  const userFor = (h: HostedDomain, req: Request): User =>
    (req as Request & { user?: User }).user ?? demoUser(h.domain.demoUser);

  /** The domain a request is for, or null after sending a 404. */
  function pick(req: Request, res: Response): HostedDomain | null {
    const id = typeof req.query.domain === "string" ? req.query.domain : undefined;
    const found = id ? byId.get(id) : hosted[0];
    if (!found) {
      res.status(404).json({
        error: `Unknown domain "${id}". This server has: ${[...byId.keys()].join(", ")}`,
        code: "unknown_domain",
      });
      return null;
    }
    return found;
  }

  /** Checks the question, model and history, or sends a 400 and returns null. */
  function parseAsk(req: Request, res: Response, domainId: string) {
    const parsed = AskBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request", code: "invalid_request" });
      return null;
    }
    // Only models from .env, so callers can't pick an expensive one.
    if (parsed.data.model && !config.allowedModels().includes(parsed.data.model)) {
      res.status(400).json({ error: `Model not allowed: ${parsed.data.model}`, code: "model_not_allowed" });
      return null;
    }
    // Keep only turns this server signed for this domain, within the history limits.
    const { history, dropped } = acceptHistory(domainId, parsed.data.history);
    if (dropped) console.log(`[history] used ${history.length} of ${parsed.data.history.length} earlier turns`);
    return { ...parsed.data, history };
  }

  /** The signature the web app sends back with this turn when it asks a follow-up. */
  const signatureFor = (domainId: string, question: string, answer: string) => signTurn(domainId, { question, answer });

  /** What the web app needs to rate an answer later, if feedback is on. */
  const feedbackFor = (
    domainId: string,
    question: string,
    result: { answer: string; model: string; traceRefs: Record<string, Record<string, string>> },
  ) =>
    feedbackEnabled()
      ? {
          feedback: {
            refs: result.traceRefs,
            token: feedbackToken(domainId, {
              question,
              answer: result.answer,
              model: result.model,
              refs: result.traceRefs,
            }),
          },
        }
      : {};

  // The domains this server hosts, for a switcher in the web app. The first is the default.
  router.get("/domains", (_req, res) => {
    res.json({
      default: hosted[0].domain.id,
      domains: hosted.map(({ domain }) => ({
        id: domain.id,
        name: domain.name,
        title: domain.ui.title,
        pattern: domain.ui.pattern ?? null,
        // Things to try, for the tour.
        examples: domain.ui.examples.slice(0, 2),
        tasks: (domain.tasks ?? []).map((t) => ({ id: t.id, name: t.name })),
      })),
    });
  });

  // Everything the web app needs to present a domain, plus the models it may offer.
  router.get("/config", (req, res) => {
    const h = pick(req, res);
    if (!h) return;
    const models = config.allowedModels();
    res.json({
      domain: h.domain.id,
      ...h.domain.ui,
      notice: config.notice(),
      feedback: feedbackEnabled(),
      // Who it's answering as. Left out for a domain with no particular demo user, where it means nothing.
      user: (({ id, name, demo }) => (!demo || h.domain.demoUser ? { id, name, demo } : null))(userFor(h, req)),
      tasks: (h.domain.tasks ?? []).map((t) => ({
        id: t.id,
        name: t.name,
        description: t.description,
        maxInputChars: maxTaskInput(t),
        ...t.ui,
      })),
      defaultModel: models[0],
      models,
    });
  });

  router.get("/models", (_req, res) => {
    const models = config.allowedModels();
    res.json({ default: models[0], models });
  });

  router.post("/ask", async (req, res, next) => {
    const h = pick(req, res);
    const body = h && parseAsk(req, res, h.domain.id);
    if (!h || !body || !admit(res)) return;
    active++;
    try {
      const started = Date.now();
      const result = await h.ask(body.question, {
        model: body.model,
        history: body.history,
        user: userFor(h, req),
      });
      budget.record(result.usage.costUsd);
      res.json({
        ...shown(result),
        signature: signatureFor(h.domain.id, body.question, result.answer),
        ...feedbackFor(h.domain.id, body.question, result),
        latencyMs: Date.now() - started,
      });
    } catch (err) {
      next(err);
    } finally {
      active--;
    }
  });

  // The same question, answered as server-sent events: start, step, text,
  // text_discard, tool_start, tool_end and blocked as they happen (see
  // AgentEvent), then done with the full result, or error.
  router.post("/ask/stream", async (req, res) => {
    const h = pick(req, res);
    const body = h && parseAsk(req, res, h.domain.id);
    if (!h || !body || !admit(res)) return;
    active++;

    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no", // stop proxies such as nginx buffering the stream
    });
    const send = (event: string, data: unknown) => {
      if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    // A comment line every 15 seconds keeps idle connections open through proxies.
    const heartbeat = setInterval(() => !res.writableEnded && res.write(": ping\n\n"), 15_000);

    // Stop working (and spending) if the browser goes away.
    const disconnected = new AbortController();
    res.on("close", () => disconnected.abort());

    try {
      const started = Date.now();
      const result = await h.ask(body.question, {
        user: userFor(h, req),
        model: body.model,
        history: body.history,
        signal: disconnected.signal,
        onEvent: (e) => send(e.type, e),
      });
      budget.record(result.usage.costUsd);
      send("done", {
        ...shown(result),
        signature: signatureFor(h.domain.id, body.question, result.answer),
        ...feedbackFor(h.domain.id, body.question, result),
        latencyMs: Date.now() - started,
      });
    } catch (err) {
      console.error(err);
      const upstream = typeof (err as { status?: unknown })?.status === "number";
      send("error", {
        error: upstream
          ? "The model provider returned an error. Try again or pick another model."
          : "Something went wrong.",
        code: upstream ? "upstream_error" : "internal_error",
      });
    } finally {
      active--;
      clearInterval(heartbeat);
      res.end();
    }
  });

  /** The task a request names, its checked input, or null after sending an error. */
  function parseTask(req: Request, res: Response, h: HostedDomain) {
    const task = taskRunners.get(h.domain.id)?.get(String(req.params.task));
    if (!task) {
      res.status(404).json({ error: `This assistant has no task "${req.params.task}".`, code: "unknown_task" });
      return null;
    }
    const parsed = TaskBody.safeParse(req.body);
    const limit = maxTaskInput(task.spec);
    if (!parsed.success || parsed.data.input.length > limit) {
      res.status(400).json({
        error: parsed.success
          ? `Keep it under ${limit.toLocaleString("en-GB")} characters`
          : (parsed.error.issues[0]?.message ?? "Invalid request"),
        code: "invalid_request",
      });
      return null;
    }
    if (parsed.data.model && !config.allowedModels().includes(parsed.data.model)) {
      res.status(400).json({ error: `Model not allowed: ${parsed.data.model}`, code: "model_not_allowed" });
      return null;
    }
    return { task, ...parsed.data };
  }

  // Runs one of the domain's tasks on one input, and returns the typed result.
  router.post("/tasks/:task", async (req, res, next) => {
    const h = pick(req, res);
    const body = h && parseTask(req, res, h);
    if (!h || !body || !admit(res)) return;
    active++;
    const disconnected = new AbortController();
    res.on("close", () => !res.writableEnded && disconnected.abort());
    try {
      const started = Date.now();
      const result = await body.task.run(body.input, {
        model: body.model,
        signal: disconnected.signal,
        user: userFor(h, req),
      });
      budget.record(result.usage.costUsd);
      res.json({ ...shown(result), latencyMs: Date.now() - started });
    } catch (err) {
      next(err);
    } finally {
      active--;
    }
  });

  // The same task, as server-sent events: step, tool_start and tool_end as they
  // happen (see TaskEvent), then done with the full result, or error.
  router.post("/tasks/:task/stream", async (req, res) => {
    const h = pick(req, res);
    const body = h && parseTask(req, res, h);
    if (!h || !body || !admit(res)) return;
    active++;
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    const send = (event: string, data: unknown) => {
      if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    const heartbeat = setInterval(() => !res.writableEnded && res.write(": ping\n\n"), 15_000);
    const disconnected = new AbortController();
    res.on("close", () => disconnected.abort());
    try {
      const started = Date.now();
      const result = await body.task.run(body.input, {
        model: body.model,
        signal: disconnected.signal,
        user: userFor(h, req),
        onEvent: (e) => send(e.type, e),
      });
      budget.record(result.usage.costUsd);
      send("done", { ...shown(result), latencyMs: Date.now() - started });
    } catch (err) {
      console.error(err);
      const upstream = typeof (err as { status?: unknown })?.status === "number";
      send("error", {
        error: upstream
          ? "The model provider returned an error. Try again or pick another model."
          : "Something went wrong.",
        code: upstream ? "upstream_error" : "internal_error",
      });
    } finally {
      active--;
      clearInterval(heartbeat);
      res.end();
    }
  });

  // Approves or cancels an action the model proposed. Only the person can do
  // this: the model has no tool for it. See actions.ts.
  router.post("/actions", async (req, res, next) => {
    const h = pick(req, res);
    if (!h) return;
    const parsed = ActionBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request", code: "invalid_request" });
      return;
    }
    try {
      const outcome = await decideAction(h.domain.id, toolsetFor(h.domain).tools, parsed.data, userFor(h, req));
      const refused = {
        invalid: [400, "That action can't be approved here."],
        expired: [410, "That proposal has expired. Ask again to get a new one."],
        already_decided: [409, "That action has already been approved or cancelled."],
        not_yours: [403, "Only the person it was prepared for can approve that."],
      } as const;
      if (outcome.status in refused) {
        const [status, error] = refused[outcome.status as keyof typeof refused];
        res.status(status).json({ error, code: outcome.status });
        return;
      }
      res.json(outcome);
    } catch (err) {
      next(err);
    }
  });

  // A thumbs up or down, with an optional comment, on one answer.
  router.post("/feedback", async (req, res, next) => {
    const h = pick(req, res);
    if (!h) return;
    const parsed = FeedbackBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid feedback", code: "invalid_request" });
      return;
    }
    if (!feedbackEnabled()) {
      res.status(404).json({ error: "Feedback isn't switched on for this server.", code: "feedback_off" });
      return;
    }
    try {
      const outcome = await recordFeedback(h.domain.id, parsed.data);
      if (outcome === "invalid") {
        res.status(400).json({ error: "That answer can't be rated.", code: "invalid_feedback" });
        return;
      }
      res.json({ ok: true, ...(outcome === "duplicate" && { note: "Already rated" }) });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
