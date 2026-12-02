import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { DocumentSource, RagDocument } from "./types.js";

/**
 * Every Markdown file in a folder (and its subfolders) as a document. The id is
 * the path without ".md", e.g. "policies/returns"; the title is the first
 * "# " heading, or the file name.
 *
 *   markdownFiles(new URL("./docs/", import.meta.url))
 *
 * urlFor, if given, turns a document id into a link the answer can cite.
 */
export function markdownFiles(folder: URL, options: { urlFor?: (id: string) => string } = {}): DocumentSource {
  return async () => {
    const root = fileURLToPath(folder);
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (name.toLowerCase().endsWith(".md")) files.push(path);
      }
    };
    walk(root);
    return files.sort().map((path): RagDocument => {
      const text = readFileSync(path, "utf8");
      const id = relative(root, path).replace(/\\/g, "/").replace(/\.md$/i, "");
      const title = /^#\s+(.+)$/m.exec(text)?.[1].trim() ?? id;
      return { id, title, text, url: options.urlFor?.(id) ?? null };
    });
  };
}
