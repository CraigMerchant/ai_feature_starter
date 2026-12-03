import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { fakeModel, useFakeModel, type Reply } from "./helpers.js";

let next: () => Reply = () => ({ text: "" });
const model = await fakeModel(() => next());
useFakeModel(model.url);
after(() => model.close());
const { judge } = await import("../src/core/evals/graders.js");

describe("the eval judge", () => {
  it("reads the verdict from its give_verdict call", async () => {
    next = () => ({ toolCalls: [{ name: "give_verdict", args: { pass: true, reason: "Says no kayaks." } }] });
    assert.deepEqual(await judge("Do you sell kayaks?", "No.", "Says no"), {
      key: "correctness",
      score: 1,
      comment: "Says no kayaks.",
    });
  });

  it("still reads JSON from a judge that answers in text", async () => {
    next = () => ({ text: 'Thinking… {"pass": false, "reason": "Invents a kayak."}' });
    assert.equal((await judge("q", "a", "c")).score, 0);
  });

  it("gives no score, rather than a 0, when the judge gives no verdict, after one retry", async () => {
    model.requests.length = 0;
    next = () => ({ text: "" });
    const r = await judge("q", "a", "c");
    assert.equal("score" in r, false, "a judge's failure doesn't count against the answer");
    assert.match(r.comment, /Not scored: the judge/);
    assert.equal(model.requests.length, 2);
  });

  it("counts a refusal by the guard as finished, and a limit as not", async () => {
    const { finished } = await import("../src/core/evals/graders.js");
    const run = (stopReason: string) => finished({ outputs: { stopReason } }).score;
    assert.deepEqual(["answered", "off_topic", "timeout", "max_iterations", "token_limit"].map(run), [1, 1, 0, 0, 0]);
  });
});
