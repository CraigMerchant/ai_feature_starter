import assert from "node:assert/strict";
import http from "node:http";
import { after, describe, it } from "node:test";

// A fake OTLP collector, to check what actually leaves the server.
const received: string[] = [];
const collector = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => (received.push(body), res.end("{}")));
});
await new Promise<void>((r) => collector.listen(0, "127.0.0.1", r));
after(() => collector.close());
Object.assign(process.env, {
  TRACING: "otel",
  TRACE_CONTENT: "true",
  OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${(collector.address() as { port: number }).port}`,
});
delete process.env.TRACE_REDACT;

const { redact, redactText, addRedactionPatterns } = await import("../src/core/redact.js");
const { tracer, flushTraces } = await import("../src/core/tracing.js");

const masked = (text: string, label: string) =>
  assert.match(redactText(text), new RegExp(`\\[${label}:[0-9a-f]{4}\\]`), text);
const kept = (text: string) => assert.equal(redactText(text), text);

describe("masking personal details", () => {
  it("masks emails, phone numbers, postcodes, NI numbers, sort codes, IBANs and IP addresses", () => {
    masked("Write to helen.ellis@example.co.uk", "EMAIL");
    masked("Call me on 07700 900123", "PHONE");
    masked("or +44 7700 900123", "PHONE");
    masked("Landline 0113 496 0000", "PHONE");
    masked("12 Mill Lane, York YO1 7AB", "POSTCODE");
    masked("NI number AB 12 34 56 C", "NINO");
    masked("Sort code 12-34-56", "SORTCODE");
    masked("IBAN GB29 NWBK 6016 1331 9268 19", "IBAN");
    masked("From 192.168.1.20", "IP");
  });

  it("masks card numbers only when they pass the card checksum", () => {
    masked("Card 4242 4242 4242 4242", "CARD");
    masked("Card 4242-4242-4242-4242", "CARD");
    kept("Reference 1234 5678 9012 3456");
  });

  it("leaves what debugging needs: ids, dates, times, prices and amounts", () => {
    kept("Policy HL-204816, claim CLM-55102, job J-102, ticket IT-2401");
    kept("On 2026-12-03 at 08:00, or 2026-12-02T08:00");
    kept("£129, 0.002 USD, 14 in stock, 25 mph gusts, 0.1 mm of rain, 5 °C");
    kept("Model deepseek/deepseek-v4.1-flash-1017");
  });

  it("gives the same value the same tag, so a trace can still be followed", () => {
    const a = redactText("helen@example.com wrote");
    const b = redactText("reply to helen@example.com");
    const c = redactText("bob@example.com");
    const tagOf = (s: string) => s.match(/\[EMAIL:[0-9a-f]{4}\]/)![0];
    assert.equal(tagOf(a), tagOf(b));
    assert.notEqual(tagOf(a), tagOf(c));
  });

  it("masks strings inside objects and arrays, and adds a domain's patterns", () => {
    addRedactionPatterns([{ label: "REG", pattern: /\b[A-Z]{2}\d{2} ?[A-Z]{3}\b/g }]);
    const out = redact({ messages: [{ role: "user", content: "My car AB12 CDE, email a@b.co" }], n: 3 });
    assert.match(out.messages[0].content, /\[REG:\w{4}\], email \[EMAIL:\w{4}\]/);
    assert.equal(out.n, 3);
  });

  it("is off with TRACE_REDACT=off", () => {
    process.env.TRACE_REDACT = "off";
    try {
      assert.equal(redact("a@b.co"), "a@b.co");
    } finally {
      delete process.env.TRACE_REDACT;
    }
  });

  it("masks what goes to the tracer, but the code still gets the real values", async () => {
    let seen = "";
    const tool = tracer.trace(
      async (email: string) => {
        seen = email;
        return { sentTo: email };
      },
      { name: "a_tool", kind: "tool" },
    );
    const result = await tool("margaret@example.com");
    await flushTraces();
    assert.equal(seen, "margaret@example.com");
    assert.equal(result.sentTo, "margaret@example.com");
    const sent = received.join("");
    assert.ok(sent.includes("a_tool"), "the span was sent");
    assert.ok(!sent.includes("margaret@example.com"), "the email address never leaves the server");
    assert.match(sent, /\[EMAIL:[0-9a-f]{4}\]/);
  });
});
