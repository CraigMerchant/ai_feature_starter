import type { EvalExample } from "./evals/types.js";
import type { DemoUser } from "./auth.js";
import type { GuardScope } from "./guard.js";
import type { HandoverConfig } from "./handover.js";
import type { RagConfig } from "./rag/types.js";
import type { RedactionPattern } from "./redact.js";
import type { TaskSpec } from "./task.js";
import type { Tool } from "./tool.js";

/**
 * Everything that changes from one use case to the next. The core (agent loop,
 * limits, tracing, API, UI and eval harness) works with any Domain.
 * See README: "Adding a domain".
 */
export interface Domain {
  /** Short id, used in trace and experiment names, e.g. "themeparkatlas". */
  id: string;
  /** Human name, shown in the UI and sent to OpenRouter as the app name. */
  name: string;
  /** The agent's instructions. The core puts today's date in front. */
  systemPrompt: string;
  tools: Tool[];
  /**
   * What's in scope, for the topic guard that blocks off-topic questions and
   * attempts to override the instructions. Leave out to have no guard.
   */
  guard?: GuardScope;
  /**
   * Documents to search (RAG). The core adds a search tool and prompt rules,
   * and `npm run rag:index` builds the index. Leave out for no documents.
   */
  rag?: RagConfig;
  /**
   * Handing over to a person: the core adds a tool that prepares a summary for
   * your team, sent through send() once the person approves. See README:
   * "Handing over to a person". Leave out for no handover.
   */
  handover?: HandoverConfig;
  /**
   * Extra personal details to mask in traces and logs, besides the built-in
   * ones (emails, phone numbers, postcodes and so on). See README: "Personal
   * data in traces".
   */
  redact?: RedactionPattern[];
  /**
   * Who every request acts as when nobody signs in (AUTH=none, the demo), e.g.
   * a made-up employee. Tools read the user with currentUser(). See README:
   * "Signing in".
   */
  demoUser?: DemoUser;
  /** Words for the web app. */
  ui: {
    title: string;
    subtitle: string;
    /** One line on the pattern this domain shows, for the demo's tour of the examples. */
    pattern?: string;
    placeholder: string;
    examples: string[];
  };
  evals?: {
    datasetName: string;
    /** Builds the dataset's examples, e.g. computing expected answers from the data. */
    buildExamples: () => Promise<EvalExample[]>;
  };
  /**
   * AI features that aren't a chat: one input in, a typed result out, such as
   * sorting an email into a category. The web app shows each as a tab next to
   * the chat. See README: "Tasks".
   */
  tasks?: TaskSpec[];
  /** Releases connections (database pools and the like) on shutdown. */
  close?: () => Promise<void>;
}
