// Builds the chosen domain's LangSmith datasets from its eval cases.
// Re-run whenever cases or data change, and before each eval run when cases
// depend on today's date or live data. It replaces the dataset's examples but
// keeps the dataset, and so its experiments.
//
//   npm run eval:sync              (DOMAIN from .env, default shop)
import { Client } from "langsmith";
import { loadDomain } from "../../domains/index.js";

const domain = await loadDomain();

// The chat's dataset, and one for each task that has evals.
const datasets: {
  name: string;
  description: string;
  build: () => Promise<{ inputs: object; outputs: { caseId: string } }[]>;
}[] = [];
if (domain.evals) {
  datasets.push({
    name: domain.evals.datasetName,
    description: `Eval questions for ${domain.name}`,
    build: domain.evals.buildExamples,
  });
}
for (const t of domain.tasks ?? []) {
  if (t.evals)
    datasets.push({
      name: t.evals.datasetName,
      description: `Eval inputs for ${domain.name}: ${t.name}`,
      build: t.evals.buildExamples,
    });
}
if (!datasets.length) throw new Error(`Domain "${domain.id}" has no evals`);

const built: {
  name: string;
  description: string;
  examples: Awaited<ReturnType<(typeof datasets)[number]["build"]>>;
}[] = [];
try {
  for (const d of datasets) built.push({ ...d, examples: await d.build() });
} finally {
  await domain.close?.();
}

const client = new Client();
for (const { name, description, examples } of built) {
  console.log(`\n${name}`);
  for (const e of examples) {
    const ref = e.outputs as { caseId: string; mustMention?: string[]; kind?: string; expected?: object };
    const what = ref.mustMention?.length
      ? ref.mustMention.join(" | ")
      : (ref.kind ?? Object.keys(ref.expected ?? {}).join(", "));
    console.log(`  ${ref.caseId.padEnd(22)} ${what}`);
  }
  const dataset = (await client.hasDataset({ datasetName: name }))
    ? await client.readDataset({ datasetName: name })
    : await client.createDataset(name, { description });
  for await (const old of client.listExamples({ datasetId: dataset.id })) {
    await client.deleteExample(old.id);
  }
  await client.createExamples({
    inputs: examples.map((e) => e.inputs as Record<string, unknown>),
    outputs: examples.map((e) => e.outputs as unknown as Record<string, unknown>),
    datasetId: dataset.id,
  });
  console.log(`Dataset "${name}" now has ${examples.length} examples.`);
}
