import { createAgent } from "./core/agent.js";
import { flushTraces } from "./core/tracing.js";
import { loadDomain } from "./domains/index.js";

// Usage: npm run ask -- "Which is the tallest coaster in Germany?" [--model <openrouter-slug>]
const args = process.argv.slice(2);
const modelFlag = args.indexOf("--model");
const model = modelFlag >= 0 ? args.splice(modelFlag, 2)[1] : undefined;
const question = args.join(" ").trim();

if (!question) {
  console.error('Usage: npm run ask -- "your question" [--model <openrouter-slug>]');
  process.exit(1);
}

const domain = await loadDomain();
try {
  const result = await createAgent(domain)(question, { model });
  console.log(`\n${result.answer}\n`);
  const cost = result.usage.costUsd === null ? "n/a" : `$${result.usage.costUsd.toFixed(5)}`;
  console.log(
    `— ${result.model} · ${result.iterations} step(s) · tools: ${result.toolCalls.map((t) => t.name).join(", ") || "none"}` +
      ` · ${result.usage.promptTokens}+${result.usage.completionTokens} tokens · ${cost}`,
  );
  if (result.guard) console.log(`— guard: ${result.guard.verdict} (${result.guard.reason}) in ${result.guard.ms}ms`);
} finally {
  // Make sure traces are sent before the process exits.
  await flushTraces();
  await domain.close?.();
}
