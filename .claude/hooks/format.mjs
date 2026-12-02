// Claude Code hook: formats each file Claude Code edits or writes with the
// repo's Prettier (see .claude/settings.json). It never blocks the edit: if
// Prettier isn't installed yet or can't format the file, it does nothing.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, relative } from "node:path";

let input = "";
for await (const chunk of process.stdin) input += chunk;
try {
  const { tool_input: tool = {}, cwd = process.cwd() } = JSON.parse(input || "{}");
  const file = tool.file_path ?? tool.path;
  const root = process.env.CLAUDE_PROJECT_DIR ?? cwd;
  const prettier = join(root, "node_modules", ".bin", "prettier");
  if (file && existsSync(file) && existsSync(prettier) && !relative(root, file).startsWith("..")) {
    execFileSync(prettier, ["--write", "--ignore-unknown", "--log-level", "warn", file], {
      cwd: root,
      stdio: "ignore",
    });
  }
} catch {
  // Formatting is a convenience here; CI's format check is the enforcement.
}
