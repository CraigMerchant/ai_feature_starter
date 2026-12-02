import type { Domain } from "./domain.js";
import { createHandoverTool, handoverPromptRules } from "./handover.js";
import { createRagTool, DEFAULT_RAG_TOOL, ragPromptRules } from "./rag/tool.js";
import type { Tool } from "./tool.js";

/** A domain's tools with the ones the core adds (document search, handover), and the prompt rules for them. */
export interface Toolset {
  tools: Tool[];
  ragToolName: string | null;
  promptRules: string;
}

// One toolset per domain, so the agent and the API's approval route share the same tools.
const cache = new WeakMap<Domain, Toolset>();

export function toolsetFor(domain: Domain): Toolset {
  const cached = cache.get(domain);
  if (cached) return cached;
  const ragToolName = domain.rag ? (domain.rag.toolName ?? DEFAULT_RAG_TOOL) : null;
  const tools = [
    ...domain.tools,
    ...(domain.rag ? [createRagTool(domain.rag)] : []),
    ...(domain.handover ? [createHandoverTool(domain.handover)] : []),
  ];
  const promptRules =
    (ragToolName ? `\n${ragPromptRules(ragToolName)}` : "") +
    (domain.handover ? `\n${handoverPromptRules(domain.handover)}` : "");
  const set = { tools, ragToolName, promptRules };
  cache.set(domain, set);
  return set;
}
