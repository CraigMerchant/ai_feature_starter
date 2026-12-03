// Builds the model comparison report from saved eval results.
//
//   npm run eval:report       reads eval-results/, writes eval-results/report.html and report.md
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildReport, renderHtml, renderMarkdown } from "./report.js";
import { loadResults, resultsDir } from "./results.js";

const dir = process.argv[2] ?? resultsDir();
const results = await loadResults(dir);
if (!results.length) {
  console.error(`No eval results in ${dir}. Run npm run eval first.`);
  process.exit(1);
}
const report = buildReport(results);
await writeFile(join(dir, "report.html"), renderHtml(report));
await writeFile(join(dir, "report.md"), renderMarkdown(report));
console.log(renderMarkdown(report));
console.log(`\nReport: ${join(dir, "report.html")}`);
