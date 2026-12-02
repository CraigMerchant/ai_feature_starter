import { createHmac, randomBytes } from "node:crypto";

// Masking personal details in traces and logs (TRACE_REDACT, on by default).
//
// Everything sent to a tracer (inputs, outputs, tool arguments and results,
// model messages, feedback comments) and the server's own log lines go through
// redact() first. It finds what patterns can find reliably: email addresses,
// phone numbers, UK postcodes, card numbers (Luhn-checked), National Insurance
// numbers, sort codes, IBANs and IP addresses, plus any patterns a domain adds.
//
// Each value becomes a tag with a short keyed hash, e.g. [EMAIL:3f2a], so the
// same email address gets the same tag everywhere in a trace, and you can still
// follow what happened, without the value being recoverable.
//
// Patterns can't find names or street addresses reliably. For those, add a
// redactor that uses entity recognition (such as Microsoft Presidio) with
// addRedactor(). And this only protects traces and logs: the model provider
// still sees the real text. See README: "Personal data in traces".

export interface RedactionPattern {
  /** Shown in the tag, e.g. "REG" gives [REG:1a2b]. */
  label: string;
  /** Needs the g flag. */
  pattern: RegExp;
  /** Optional extra check on a match, e.g. a checksum. */
  valid?: (match: string) => boolean;
}

/** Luhn's check, so only real card numbers are masked, not any long number. */
function luhn(match: string): boolean {
  const digits = match.replace(/\D/g, "");
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return sum % 10 === 0;
}

// Order matters: longer, more specific patterns first, so a card number isn't half-masked as a phone number.
export const BUILT_IN_PATTERNS: RedactionPattern[] = [
  { label: "EMAIL", pattern: /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi },
  { label: "CARD", pattern: /\b\d(?:[ -]?\d){12,18}\b/g, valid: luhn },
  { label: "IBAN", pattern: /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){3,7}(?: ?[A-Z0-9]{1,3})?\b/g },
  { label: "NINO", pattern: /\b[A-CEGHJ-PR-TW-Z]{2} ?\d{2} ?\d{2} ?\d{2} ?[A-D]\b/g },
  { label: "PHONE", pattern: /(?<![\w+])\+\d{1,3}[ -]?\(?\d{1,4}\)?(?:[ -]?\d){6,10}\b/g },
  { label: "PHONE", pattern: /\b0\d{2,4}[ -]?\d{3,4}[ -]?\d{3,4}\b/g },
  { label: "SORTCODE", pattern: /\b\d{2}-\d{2}-\d{2}\b/g },
  { label: "POSTCODE", pattern: /\b[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}\b/gi },
  { label: "IP", pattern: /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g },
];

const key = process.env.CONVERSATION_SECRET?.trim() || randomBytes(32).toString("hex");
const tag = (label: string, value: string) =>
  `[${label}:${createHmac("sha256", key).update(value).digest("hex").slice(0, 4)}]`;

const extraPatterns: RedactionPattern[] = [];
const extraRedactors: ((text: string) => string)[] = [];

/** Adds patterns, e.g. from a domain. The same pattern added twice is used once. */
export function addRedactionPatterns(patterns: RedactionPattern[] = []) {
  for (const p of patterns) {
    if (!extraPatterns.some((e) => e.label === p.label && e.pattern.source === p.pattern.source)) extraPatterns.push(p);
  }
}

/** Adds a redactor of your own, run after the patterns: text in, masked text out. */
export function addRedactor(fn: (text: string) => string) {
  extraRedactors.push(fn);
}

/** Whether personal details are masked in traces and logs. TRACE_REDACT=off turns it off. */
export const redactionEnabled = () => (process.env.TRACE_REDACT ?? "pii").trim().toLowerCase() !== "off";

/** Masks personal details in one string. */
export function redactText(text: string): string {
  let out = text;
  for (const p of [...BUILT_IN_PATTERNS, ...extraPatterns]) {
    out = out.replace(p.pattern, (m) => (m.startsWith("[") || (p.valid && !p.valid(m)) ? m : tag(p.label, m)));
  }
  for (const fn of extraRedactors) out = fn(out);
  return out;
}

/** Masks personal details in any value: strings, and the strings inside arrays and objects. */
export function redact<T>(value: T): T {
  if (!redactionEnabled()) return value;
  const walk = (v: unknown, depth: number): unknown => {
    if (typeof v === "string") return redactText(v);
    if (depth > 20 || v === null || typeof v !== "object") return v;
    if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1));
    // Only plain objects: anything else (a Date, a stream) is left as it is.
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) return v;
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, walk(x, depth + 1)]));
  };
  return walk(value, 0) as T;
}
