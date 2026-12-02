// The contract between a domain's eval cases and the core's graders.

import type { Turn } from "../conversation.js";

/** What a good answer looks like. Stored as the example's reference outputs in LangSmith. */
export interface Reference {
  caseId: string;
  /**
   * fact:    the answer must mention every value in mustMention
   * judged:  an LLM judge checks the answer against criterion
   * refusal: no tools may be called, and the judge checks it declined
   */
  kind: "fact" | "judged" | "refusal";
  expectedTools: string[];
  mustMention: string[];
  criterion: string | null;
  /** URLs the answer must link to one of, e.g. a data provider's credit. Empty: no check. */
  mustCite: string[];
  /** Document ids, any one of which the search should return (RAG). Leave out: no check. */
  expectedDocs?: string[];
}

/** What a task's result should be. Stored as the example's reference outputs in LangSmith. */
export interface TaskReference {
  caseId: string;
  /** Fields the result must have, with their values. Strings are compared ignoring case and punctuation. */
  expected: Record<string, unknown>;
  /** For free-text fields, such as a draft reply: an LLM judge checks the whole result against this. */
  criterion: string | null;
}

export interface TaskEvalExample {
  inputs: { input: string };
  outputs: TaskReference;
}

export interface EvalExample {
  /** history: earlier turns, for a follow-up question. */
  inputs: { question: string; history?: Turn[] };
  outputs: Reference;
}
