import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/** One earlier exchange in a conversation. */
export interface Turn {
  question: string;
  answer: string;
}

/** A turn as the web app sends it back: with the signature the API gave its answer. */
export interface SignedTurn extends Turn {
  signature: string;
}

export const historyLimits = {
  /** Earlier turns sent to the model. Older ones are dropped. */
  maxTurns: Number(process.env.HISTORY_MAX_TURNS) || 6,
  /** Total characters of history, roughly 4 per token. Older turns are dropped first. */
  maxChars: Number(process.env.HISTORY_MAX_CHARS) || 12_000,
  /** A long earlier answer is cut to this many characters. */
  maxAnswerChars: 3_000,
};

// The conversation is kept by the web app, not the server, so the server signs
// each answer it gives. A turn sent back without a valid signature (a forged
// "assistant" reply, a common jailbreak trick) is dropped. With no
// CONVERSATION_SECRET, a random key is used, so conversations simply start
// afresh after a restart; set one when running several instances.
const secret = process.env.CONVERSATION_SECRET?.trim() || randomBytes(32).toString("hex");

export function signTurn(domainId: string, turn: Turn): string {
  return createHmac("sha256", secret)
    .update(`${domainId}\u0000${turn.question}\u0000${turn.answer}`)
    .digest("base64url");
}

/** Whether this server signed the turn, for this domain. */
export function verifyTurn(domainId: string, turn: SignedTurn): boolean {
  const expected = Buffer.from(signTurn(domainId, turn));
  const given = Buffer.from(turn.signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/**
 * The turns the agent may use: those signed by this server for this domain,
 * newest kept first, within the turn and character limits, in their original order.
 */
export function acceptHistory(domainId: string, turns: SignedTurn[]): { history: Turn[]; dropped: number } {
  const signed = turns.filter((t) => verifyTurn(domainId, t));
  const kept: Turn[] = [];
  let chars = 0;
  for (const t of [...signed].reverse()) {
    const answer =
      t.answer.length > historyLimits.maxAnswerChars ? `${t.answer.slice(0, historyLimits.maxAnswerChars)}…` : t.answer;
    const size = t.question.length + answer.length;
    if (kept.length >= historyLimits.maxTurns || chars + size > historyLimits.maxChars) break;
    kept.unshift({ question: t.question, answer });
    chars += size;
  }
  return { history: kept, dropped: turns.length - kept.length };
}
