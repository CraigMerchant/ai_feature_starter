import { appendFile } from "node:fs/promises";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { redact } from "./redact.js";
import { tracer, type TraceRefs } from "./tracing.js";
import { traceContent, type Feedback } from "./tracers/types.js";

// User feedback: a thumbs up or down, and an optional comment, on one answer.
// It goes to every tracer that recorded the question (a LangSmith feedback
// score, an OpenTelemetry span in the question's trace), and to FEEDBACK_LOG
// if set, a JSON Lines file that works without any tracing tool.

const secret = process.env.CONVERSATION_SECRET?.trim() || randomBytes(32).toString("hex");

/** What the web app sends back to rate an answer. */
export interface FeedbackRequest {
  question: string;
  answer: string;
  model: string;
  refs: TraceRefs;
  /** From the answer; proves the refs, question and answer came from this server. */
  token: string;
  score: 0 | 1;
  comment?: string;
}

const payload = (domainId: string, r: Pick<FeedbackRequest, "question" | "answer" | "model" | "refs">) =>
  JSON.stringify([domainId, r.question, r.answer, r.model, r.refs]);

/** The token an answer comes with, so only real answers can be rated, and only once per trace. */
export function feedbackToken(
  domainId: string,
  r: Pick<FeedbackRequest, "question" | "answer" | "model" | "refs">,
): string {
  return createHmac("sha256", secret).update(payload(domainId, r)).digest("base64url");
}

function validToken(domainId: string, r: FeedbackRequest): boolean {
  const expected = Buffer.from(feedbackToken(domainId, r));
  const given = Buffer.from(r.token);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** Whether feedback goes anywhere: a tracer that records questions, or a log file. */
export const feedbackEnabled = () =>
  Boolean(process.env.FEEDBACK_LOG?.trim()) || process.env.LANGSMITH_TRACING === "true" || tracer.id.includes("otel");

// Each answer can be rated once per server run; later ratings of the same answer are ignored.
const rated = new Set<string>();

/** Records feedback. "invalid" when the token doesn't match (a forged or edited request). */
export async function recordFeedback(
  domainId: string,
  r: FeedbackRequest,
): Promise<"recorded" | "invalid" | "duplicate"> {
  if (!validToken(domainId, r)) return "invalid";
  if (rated.has(r.token)) return "duplicate";
  rated.add(r.token);

  const feedback: Feedback = { score: r.score, ...(r.comment?.trim() && { comment: r.comment.trim() }) };
  const tasks: Promise<unknown>[] = [tracer.recordFeedbackAll(r.refs, feedback)];
  const log = process.env.FEEDBACK_LOG?.trim();
  if (log) {
    const withContent = traceContent();
    const line = {
      at: new Date().toISOString(),
      domain: domainId,
      model: r.model,
      score: r.score,
      ...(withContent &&
        redact({
          question: r.question,
          answer: r.answer,
          ...(feedback.comment && { comment: feedback.comment }),
        })),
      refs: r.refs,
    };
    tasks.push(appendFile(log, `${JSON.stringify(line)}\n`));
  }
  const results = await Promise.allSettled(tasks);
  for (const res of results) if (res.status === "rejected") console.warn(`[feedback] couldn't record: ${res.reason}`);
  console.log(`[feedback] ${domainId}: ${r.score ? "👍" : "👎"}${feedback.comment ? " with a comment" : ""}`);
  return "recorded";
}
