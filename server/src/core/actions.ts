import { appendFile } from "node:fs/promises";
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { signTurn, verifyTurn, type SignedTurn } from "./conversation.js";
import { hasRole, runAs, type User } from "./auth.js";
import { redact } from "./redact.js";
import type { Tool } from "./tool.js";
import { tracer, type TraceRefs } from "./tracing.js";

// Actions that need approval. When the model calls a tool that has `approval`,
// nothing runs: the agent returns a proposed action, signed by this server,
// and the web app shows it as a card. Only the person can approve it, by
// sending it back to POST /api/actions. The model has no way to: approving
// isn't a tool. Every decision, and what came of it, is written to the audit
// log (AUDIT_LOG, a JSON Lines file, and the server log).

const secret = process.env.CONVERSATION_SECRET?.trim() || randomBytes(32).toString("hex");

/** How long a proposal can wait for a decision. */
const EXPIRES_MS = (Number(process.env.ACTION_EXPIRY_MINUTES) || 15) * 60_000;

/** A proposed action, as the web app gets it. */
export interface ProposedAction {
  id: string;
  tool: string;
  title: string;
  details: Record<string, string>;
  input: unknown;
  expiresAt: number;
  /** Where the question that proposed it was traced, so the audit log can point to it. */
  refs: TraceRefs;
  /** The user it was proposed for. Only they can approve it. */
  userId: string;
  /** Proves this server proposed exactly this action. */
  token: string;
}

/** The lines added to an answer once its action is decided. The agent's prompt explains them (see agent.ts). */
export const APPROVED = "✅ **Approved:**";
export const CANCELLED = "❌ **Cancelled:**";

/** What the web app sends back: the action as it was proposed, and the decision. */
export interface ActionDecision {
  action: Pick<ProposedAction, "id" | "tool" | "input" | "expiresAt" | "refs" | "userId" | "token">;
  approve: boolean;
  /** The conversation turn the action came from, so the answer can say what happened. */
  turn?: SignedTurn;
}

export type DecisionOutcome =
  | { status: "done"; message: string; result: unknown; turn?: { answer: string; signature: string } }
  | { status: "cancelled"; turn?: { answer: string; signature: string } }
  | { status: "failed"; error: string }
  | { status: "invalid" | "expired" | "already_decided" | "not_yours" };

const sign = (domainId: string, a: Pick<ProposedAction, "id" | "tool" | "input" | "expiresAt" | "refs" | "userId">) =>
  createHmac("sha256", secret)
    .update(JSON.stringify(["action", domainId, a.id, a.tool, a.input, a.expiresAt, a.refs, a.userId]))
    .digest("base64url");

/** Turns a call to an approval tool into a proposal. The input must already be checked by the tool's schema. */
export function proposeAction(
  domainId: string,
  tool: Tool,
  input: unknown,
  refs: TraceRefs,
  userId: string,
): ProposedAction {
  const approval = tool.approval!;
  const base = { id: randomUUID(), tool: tool.name, input, expiresAt: Date.now() + EXPIRES_MS, refs, userId };
  return {
    ...base,
    title: approval.title(input as never),
    details: approval.details?.(input as never) ?? {},
    token: sign(domainId, base),
  };
}

// Each action can be decided once. This is per server process: with several
// instances, keep decisions in a shared store (a database table), and rely on
// the action id as an idempotency key in the system that does the work.
const decided = new Set<string>();

// The AUDIT_LOG file is the full record, so keep it somewhere access-controlled.
// The copy in the server log has personal details masked (TRACE_REDACT), since
// server logs usually go to a hosting platform.
async function audit(entry: Record<string, unknown>) {
  const line = { at: new Date().toISOString(), ...entry };
  console.log(`[audit] ${JSON.stringify(redact(line))}`);
  const file = process.env.AUDIT_LOG?.trim();
  if (file) {
    await appendFile(file, `${JSON.stringify(line)}\n`).catch((err) =>
      console.warn(`[audit] couldn't write ${file}: ${err}`),
    );
  }
}

/** The turn's answer with a line saying what happened, newly signed. Null if the turn isn't one this server signed. */
function updateTurn(domainId: string, turn: SignedTurn | undefined, line: string) {
  if (!turn || !verifyTurn(domainId, turn)) return undefined;
  const answer = `${turn.answer}\n\n${line}`;
  return { answer, signature: signTurn(domainId, { question: turn.question, answer }) };
}

/** Approves or cancels a proposed action. Runs the tool only on approval of a genuine, unexpired, undecided proposal. */
/**
 * Approves or cancels a proposed action, as the user deciding. Only the user it
 * was proposed for can decide it, and only if they still have the tool's role.
 */
export async function decideAction(
  domainId: string,
  tools: Tool[],
  d: ActionDecision,
  user: User,
): Promise<DecisionOutcome> {
  return runAs(user, () => decide(domainId, tools, d, user));
}

async function decide(domainId: string, tools: Tool[], d: ActionDecision, user: User): Promise<DecisionOutcome> {
  const { action } = d;
  const expected = Buffer.from(sign(domainId, action));
  const given = Buffer.from(action.token);
  const tool = tools.find((t) => t.name === action.tool && t.approval);
  if (!tool || expected.length !== given.length || !timingSafeEqual(expected, given)) return { status: "invalid" };
  if (action.userId !== user.id || !hasRole(user, tool.roles)) return { status: "not_yours" };
  if (decided.has(action.id)) return { status: "already_decided" };
  if (Date.now() > action.expiresAt) return { status: "expired" };
  decided.add(action.id);

  const record = {
    domain: domainId,
    actionId: action.id,
    tool: action.tool,
    input: action.input,
    user: { id: user.id, name: user.name, ...(user.demo && { demo: true }) },
    refs: action.refs,
  };
  if (!d.approve) {
    await audit({ ...record, decision: "cancelled" });
    return { status: "cancelled", turn: updateTurn(domainId, d.turn, `${CANCELLED} nothing was done.`) };
  }

  const run = tracer.trace((input: unknown) => tool.run(tool.schema.parse(input), { actionId: action.id, user }), {
    name: `approved_${tool.name}`,
    kind: "tool",
    metadata: { domain: domainId, actionId: action.id },
  });
  try {
    const result = await run(action.input);
    const message =
      typeof (result as { message?: unknown })?.message === "string"
        ? (result as { message: string }).message
        : "Done.";
    await audit({ ...record, decision: "approved", outcome: "done", message });
    return { status: "done", message, result, turn: updateTurn(domainId, d.turn, `${APPROVED} ${message}`) };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    await audit({ ...record, decision: "approved", outcome: "failed", error });
    return { status: "failed", error };
  }
}
