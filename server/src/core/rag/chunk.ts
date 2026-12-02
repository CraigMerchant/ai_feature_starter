import { createHash } from "node:crypto";
import type { Chunk, RagDocument } from "./types.js";

const DEFAULT_MAX_CHARS = 1200;
const DEFAULT_OVERLAP_CHARS = 150;

interface Section {
  heading: string;
  paragraphs: string[];
}

/** Splits Markdown into sections at headings, keeping each section's heading path. */
function sections(text: string): Section[] {
  const out: Section[] = [];
  const path: string[] = [];
  let current: Section = { heading: "", paragraphs: [] };
  let paragraph: string[] = [];
  const endParagraph = () => {
    const p = paragraph.join("\n").trim();
    if (p) current.paragraphs.push(p);
    paragraph = [];
  };
  for (const line of text.split(/\r?\n/)) {
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      endParagraph();
      if (current.paragraphs.length) out.push(current);
      const level = h[1].length;
      path.length = level - 1;
      path[level - 1] = h[2].trim();
      current = { heading: path.filter(Boolean).join(" › "), paragraphs: [] };
    } else if (!line.trim()) {
      endParagraph();
    } else {
      paragraph.push(line);
    }
  }
  endParagraph();
  if (current.paragraphs.length) out.push(current);
  return out;
}

/** Splits text longer than max at sentence ends, or failing that at spaces. */
function splitLong(text: string, max: number): string[] {
  if (text.length <= max) return [text];
  const parts: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const window = rest.slice(0, max);
    const cut = Math.max(window.lastIndexOf(". "), window.lastIndexOf("\n"));
    const at = cut > max * 0.5 ? cut + 1 : window.lastIndexOf(" ") > 0 ? window.lastIndexOf(" ") : max;
    parts.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

/** The last `chars` characters of text, starting at a word boundary. */
function tail(text: string, chars: number): string {
  if (text.length <= chars) return text;
  const t = text.slice(-chars);
  const space = t.indexOf(" ");
  return space >= 0 ? t.slice(space + 1) : t;
}

const hashOf = (...parts: string[]) => createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 16);

/**
 * Splits a document into chunks of about maxChars, along headings and
 * paragraphs, with a little overlap between neighbouring chunks of a section so
 * a sentence cut at a boundary is still found. Each chunk's text starts with
 * the document title and heading path, which helps both kinds of search.
 */
export function chunkDocument(doc: RagDocument, options: { maxChars?: number; overlapChars?: number } = {}): Chunk[] {
  const max = options.maxChars ?? DEFAULT_MAX_CHARS;
  const overlap = options.overlapChars ?? DEFAULT_OVERLAP_CHARS;
  const chunks: Chunk[] = [];
  for (const section of sections(doc.text)) {
    // Leave room for the overlap carried into the next chunk.
    const pieces = section.paragraphs.flatMap((p) => splitLong(p, Math.max(200, max - overlap)));
    // A document's own top heading is usually its title: don't repeat it.
    const heading = section.heading.startsWith(doc.title)
      ? section.heading.slice(doc.title.length).replace(/^ › /, "")
      : section.heading;
    let body = "";
    const flush = () => {
      if (!body.trim()) return;
      const label = [doc.title, heading].filter(Boolean).join(" › ");
      const text = `${label}\n\n${body.trim()}`;
      chunks.push({
        id: `${doc.id}#${chunks.length + 1}`,
        docId: doc.id,
        title: doc.title,
        heading,
        url: doc.url ?? null,
        text,
        hash: hashOf(doc.title, text),
      });
    };
    for (const piece of pieces) {
      if (body && body.length + piece.length + 2 > max) {
        const carry = tail(body, overlap);
        flush();
        body = carry ? `${carry}\n\n` : "";
      }
      body += `${piece}\n\n`;
    }
    flush();
  }
  return chunks;
}
