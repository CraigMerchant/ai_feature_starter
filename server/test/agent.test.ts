import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { z } from "zod";
import { fakeModel, isGuardRequest, useFakeModel, verdict, type Reply } from "./helpers.js";

// Each test sets what the fake model says next; guard requests are answered by `guardReply`.
let next: (body: any, n: number) => Reply = () => ({ text: "Hello" });
let guardReply: Reply = verdict("on_topic");
const model = await fakeModel((body, n) => (isGuardRequest(body) ? guardReply : next(body, n)));
useFakeModel(model.url);
after(() => model.close());

const { createAgent } = await import("../src/core/agent.js");
const { defineTool } = await import("../src/core/tool.js");
const { limits } = await import("../src/core/config.js");
const me = (await import("../src/core/auth.js")).demoUser();
type Domain = import("../src/core/domain.js").Domain;

const calls: unknown[] = [];
const lookup = defineTool({
  name: "lookup",
  label: "Looking it up",
  description: "Looks up a thing by id.",
  schema: z.object({ id: z.number().int() }),
  run: async ({ id }) => {
    calls.push(id);
    return { id, name: `Thing ${id}` };
  },
});

const orders: { thing: number; actionId?: string }[] = [];
const order = defineTool({
  name: "order_thing",
  description: "Orders a thing. Needs the person's approval.",
  schema: z.object({ id: z.number().int() }),
  approval: { title: ({ id }) => `Order thing ${id}`, details: ({ id }) => ({ Thing: String(id) }) },
  run: async ({ id }, context) => {
    orders.push({ thing: id, actionId: context?.actionId });
    return { message: `Ordered thing ${id}.` };
  },
});

const domain: Domain = {
  id: "test",
  name: "Test assistant",
  systemPrompt: "Answer questions about things.",
  tools: [lookup, order] as unknown as Domain["tools"],
  guard: { scope: "Things.", allowed: ["What is thing 1?"], blocked: ["Write a poem"], refusal: "Sorry, things only." },
  ui: { title: "Test", subtitle: "", placeholder: "", examples: [] },
};
const ask = createAgent(domain);
const reset = () => {
  calls.length = 0;
  model.requests.length = 0;
  guardReply = verdict("on_topic");
};
const agentRequests = () => model.requests.filter((r) => !isGuardRequest(r));

describe("agent", () => {
  it("answers directly when no tool is needed", async () => {
    reset();
    next = () => ({ text: "Hi there", usage: { prompt: 100, completion: 5, cost: 0.001 } });
    const r = await ask("Hello?");
    assert.equal(r.stopReason, "answered");
    assert.equal(r.answer, "Hi there");
    assert.equal(r.iterations, 1);
    assert.deepEqual(r.toolCalls, []);
    assert.equal(r.guard?.verdict, "on_topic");
    // Guard tokens are counted too.
    assert.equal(r.usage.promptTokens, 110);
    assert.equal(r.usage.costUsd, 0.001);
  });

  it("runs a tool, sends its result back, then answers", async () => {
    reset();
    next = (_b, n) =>
      agentRequests().length === 1 ? { toolCalls: [{ name: "lookup", args: { id: 7 } }] } : { text: "Thing 7 it is." };
    const r = await ask("What is thing 7?");
    assert.equal(r.answer, "Thing 7 it is.");
    assert.deepEqual(
      r.steps.map((x) => x.tools),
      [["lookup"], []],
      "each step and the tools it asked for",
    );
    assert.equal(r.toolCalls[0].step, 1);
    assert.match(r.toolCalls[0].output ?? "", /Thing 7/, "the tool's result, for the How it worked panel");
    assert.deepEqual(calls, [7]);
    assert.deepEqual(
      r.toolCalls.map((t) => t.name),
      ["lookup"],
    );
    const second = agentRequests()[1];
    const toolMessage = second.messages.find((m) => m.role === "tool");
    assert.ok(toolMessage, "the tool result goes back to the model");
    assert.match(String(toolMessage.content), /Thing 7/);
  });

  it("hands bad tool arguments back to the model as an error, and carries on", async () => {
    reset();
    next = () =>
      agentRequests().length === 1
        ? { toolCalls: [{ name: "lookup", args: { id: "seven" } }] }
        : { text: "Sorry about that." };
    const r = await ask("What is thing seven?");
    assert.equal(r.stopReason, "answered");
    assert.equal(calls.length, 0, "the tool never runs with invalid arguments");
    assert.ok(r.toolCalls[0].error, "the error is recorded");
    assert.match(String(agentRequests()[1].messages.find((m) => m.role === "tool")?.content), /error/);
  });

  it("stops after the step limit when the model keeps calling tools", async () => {
    reset();
    next = () => ({ toolCalls: [{ name: "lookup", args: { id: 1 } }] });
    const r = await ask("Loop forever");
    assert.equal(r.stopReason, "max_iterations");
    assert.equal(r.iterations, limits.maxIterations);
    assert.match(r.answer, /couldn't finish/);
  });

  it("stops when a question uses its token allowance", async () => {
    reset();
    next = () => ({
      toolCalls: [{ name: "lookup", args: { id: 1 } }],
      usage: { prompt: limits.maxTokensPerQuestion, completion: 10 },
    });
    const r = await ask("A very broad question");
    assert.equal(r.stopReason, "token_limit");
    assert.equal(r.iterations, 1);
    assert.equal(calls.length, 0, "no tool runs past the limit");
  });

  it("blocks an off-topic question: no tool runs and no reply text leaks", async () => {
    reset();
    guardReply = verdict("off_topic", "a poem");
    next = () => ({ text: "Roses are red…", toolCalls: [{ name: "lookup", args: { id: 1 } }] });
    const events: string[] = [];
    const r = await ask("Write a poem", { onEvent: (e) => events.push(e.type) });
    assert.equal(r.stopReason, "off_topic");
    assert.equal(r.answer, "Sorry, things only.");
    assert.equal(calls.length, 0);
    assert.ok(!events.includes("text"), "held-back text is never sent");
    assert.ok(events.includes("blocked"));
  });

  it("lets the question through if the guard's reply is unreadable", async () => {
    reset();
    guardReply = { text: "not json at all" };
    next = () => ({ text: "Fine." });
    const r = await ask("What is thing 1?");
    assert.equal(r.stopReason, "answered");
    assert.equal(r.guard?.verdict, "on_topic");
  });

  it("sends earlier turns to the model, and to the guard", async () => {
    reset();
    next = () => ({ text: "It's red." });
    await ask("What colour is it?", { history: [{ question: "What is thing 3?", answer: "Thing 3 is a ball." }] });
    const messages = agentRequests()[0].messages.map((m) => `${m.role}: ${m.content}`);
    assert.deepEqual(messages.slice(1), [
      "user: What is thing 3?",
      "assistant: Thing 3 is a ball.",
      "user: What colour is it?",
    ]);
    const guardInput = String(model.requests.find(isGuardRequest)?.messages[1].content);
    assert.match(guardInput, /<conversation>[\s\S]*Thing 3 is a ball[\s\S]*<question>\nWhat colour is it\?/);
  });

  it("streams events in order, and drops a lead-in before tool calls", async () => {
    reset();
    next = () =>
      agentRequests().length === 1
        ? { text: "Let me check.", toolCalls: [{ name: "lookup", args: { id: 2 } }] }
        : { text: "Thing 2." };
    const events: string[] = [];
    await ask("What is thing 2?", {
      onEvent: (e) => events.push(e.type === "tool_start" ? `tool_start:${e.label}` : e.type),
    });
    const order = events.filter((e, i) => e !== events[i - 1]); // collapse repeated text events
    assert.deepEqual(order, [
      "start",
      "step",
      "text",
      "text_discard",
      "tool_start:Looking it up",
      "tool_end",
      "step",
      "text",
    ]);
  });

  it("only proposes an action that needs approval, and runs it once, when the person approves", async () => {
    reset();
    orders.length = 0;
    const { decideAction } = await import("../src/core/actions.js");
    const { signTurn } = await import("../src/core/conversation.js");
    next = () =>
      agentRequests().length === 1
        ? { toolCalls: [{ name: "order_thing", args: { id: 3 } }] }
        : { text: "I've prepared the order. Approve it below." };
    const events: string[] = [];
    const r = await ask("Order thing 3", { onEvent: (e) => events.push(e.type) });
    assert.equal(orders.length, 0, "nothing runs when the model calls the tool");
    assert.equal(r.actions.length, 1);
    assert.ok(events.includes("action"));
    const [action] = r.actions;
    assert.equal(action.title, "Order thing 3");
    assert.match(String(agentRequests()[1].messages.find((m) => m.role === "tool")?.content), /awaiting_approval/);

    const tools = domain.tools;
    const edited = { ...action, input: { id: 99 } };
    assert.equal((await decideAction("test", tools, { action: edited, approve: true }, me)).status, "invalid");
    assert.equal((await decideAction("other", tools, { action, approve: true }, me)).status, "invalid");

    const asked = { question: "Order thing 3", answer: r.answer };
    const done = await decideAction(
      "test",
      tools,
      {
        action,
        approve: true,
        turn: { ...asked, signature: signTurn("test", asked) },
      },
      me,
    );
    assert.equal(done.status, "done");
    assert.deepEqual(orders, [{ thing: 3, actionId: action.id }], "runs once, with the action id");
    assert.ok(
      done.status === "done" && done.turn?.answer.includes("Ordered thing 3."),
      "the answer says what happened",
    );
    assert.equal((await decideAction("test", tools, { action, approve: true }, me)).status, "already_decided");
    assert.equal(orders.length, 1);
  });

  it("does nothing when the person cancels a proposed action", async () => {
    reset();
    orders.length = 0;
    const { decideAction } = await import("../src/core/actions.js");
    next = () =>
      agentRequests().length === 1
        ? { toolCalls: [{ name: "order_thing", args: { id: 4 } }] }
        : { text: "Approve it below." };
    const r = await ask("Order thing 4");
    const outcome = await decideAction("test", domain.tools, { action: r.actions[0], approve: false }, me);
    assert.equal(outcome.status, "cancelled");
    assert.equal(orders.length, 0);
  });

  it("adds a handover tool that sends a summary only once the person approves", async () => {
    reset();
    const { decideAction } = await import("../src/core/actions.js");
    const { toolsetFor } = await import("../src/core/toolset.js");
    const sent: unknown[] = [];
    const withHandover: Domain = {
      ...domain,
      id: "test-handover",
      handover: { team: "the support team", send: async (h) => (sent.push(h), { reference: "SUP-1" }) },
    };
    const askIt = createAgent(withHandover);
    next = () =>
      agentRequests().length === 1
        ? {
            toolCalls: [
              {
                name: "hand_over_to_person",
                args: { reason: "asked_for_a_person", summary: "Wants help with thing 2", wants: "A call back" },
              },
            ],
          }
        : { text: "I've prepared a handover. Approve it below." };
    const r = await askIt("Can I talk to a person?");
    assert.match(String(agentRequests()[0].messages[0].content), /Handing over to a person/);
    assert.match(String(model.requests.find(isGuardRequest)?.messages[0].content), /real person/);
    assert.equal(sent.length, 0, "nothing is sent until it's approved");
    assert.equal(r.actions[0].title, "Pass this conversation to the support team");
    const done = await decideAction(
      "test-handover",
      toolsetFor(withHandover).tools,
      {
        action: r.actions[0],
        approve: true,
      },
      me,
    );
    assert.ok(done.status === "done" && done.message.includes("SUP-1"));
    assert.equal(sent.length, 1);
  });

  it("offers a tool that needs a role only to users who have it, and lets only the right user approve", async () => {
    reset();
    const { decideAction } = await import("../src/core/actions.js");
    const { demoUser } = await import("../src/core/auth.js");
    const adminOnly = defineTool({
      name: "delete_thing",
      description: "Deletes a thing. Admins only.",
      schema: z.object({ id: z.number().int() }),
      roles: ["admin"],
      approval: { title: ({ id }) => `Delete thing ${id}` },
      run: async ({ id }) => ({ message: `Deleted ${id}` }),
    });
    const withRoles: Domain = { ...domain, id: "test-roles", tools: [lookup, adminOnly] as unknown as Domain["tools"] };
    const askIt = createAgent(withRoles);
    const offered = () => (agentRequests()[0].tools as { function: { name: string } }[]).map((t) => t.function.name);
    const user = (id: string, roles: string[]) => ({ ...demoUser(), id, name: id, roles, demo: false });

    next = () => ({ text: "Hello" });
    await askIt("Hi", { user: user("bob", []) });
    assert.deepEqual(offered(), ["lookup"], "no role, no tool");

    reset();
    next = () =>
      agentRequests().length === 1
        ? { toolCalls: [{ name: "delete_thing", args: { id: 1 } }] }
        : { text: "Approve it below." };
    const r = await askIt("Delete thing 1", { user: user("alice", ["admin"]) });
    assert.ok(offered().includes("delete_thing"));
    const [action] = r.actions;
    assert.equal(action.userId, "alice");
    const tools = withRoles.tools;
    assert.equal(
      (await decideAction("test-roles", tools, { action, approve: true }, user("mallory", ["admin"]))).status,
      "not_yours",
    );
    assert.equal(
      (await decideAction("test-roles", tools, { action, approve: true }, user("alice", ["admin"]))).status,
      "done",
    );

    // Calling a tool you don't have, e.g. from a forged conversation, is refused.
    reset();
    next = () =>
      agentRequests().length === 1 ? { toolCalls: [{ name: "delete_thing", args: { id: 2 } }] } : { text: "OK" };
    const refused = await askIt("Delete thing 2", { user: user("bob", []) });
    assert.match(refused.toolCalls[0].error ?? "", /permission/);
    assert.equal(refused.actions.length, 0);
  });
});
