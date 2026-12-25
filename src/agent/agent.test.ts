// Tests for the agent: business rules, tool security, and the loop itself.
// The loop is tested with a scripted fake Claude: free, offline, deterministic.

import assert from "node:assert/strict";
import { test } from "node:test";
import type Anthropic from "@anthropic-ai/sdk";
import { runAgent, type ModelCall } from "./loop.js";
import { createOrderDb } from "./orders.js";
import { checkEligibility, tools, type ToolContext } from "./tools.js";

const ctx = (): ToolContext => ({ orders: createOrderDb(), searchDocs: async () => [] });
const tool = (name: string) => tools.find((t) => t.definition.name === name)!;

// ---- Business rules ----

test("return rules: window, hygiene, gift cards, final sale, not delivered", () => {
  const db = createOrderDb();
  const nw1001 = db.get("NW-1001")!;
  const cable = nw1001.items.find((i) => i.sku === "CB-USB")!;
  const headphones = nw1001.items.find((i) => i.sku === "HP-200")!;

  assert.equal(checkEligibility(nw1001, cable, false).eligible, true);
  assert.equal(checkEligibility(nw1001, headphones, false).eligible, false); // opened, not faulty
  assert.equal(checkEligibility(nw1001, headphones, true).eligible, true); // faulty is OK

  const laptopOrder = db.get("NW-1002")!;
  assert.match(checkEligibility(laptopOrder, laptopOrder.items[0], false).reason, /30 days/);

  const notDelivered = db.get("NW-1003")!;
  assert.equal(checkEligibility(notDelivered, notDelivered.items[0], false).eligible, false);

  const carol = db.get("NW-1004")!;
  assert.equal(checkEligibility(carol, carol.items[0], false).eligible, false); // gift card
  assert.equal(checkEligibility(carol, carol.items[1], false).eligible, false); // final sale
});

// ---- Tool security ----

test("lookup_order needs the matching email and leaks nothing otherwise", async () => {
  const c = ctx();
  const wrongEmail = await tool("lookup_order").run({ order_id: "NW-1001", email: "bob@example.com" }, c);
  const noSuchOrder = await tool("lookup_order").run({ order_id: "NW-9999", email: "bob@example.com" }, c);
  assert.deepEqual(wrongEmail, noSuchOrder); // same error: can't probe which orders exist

  const ok = (await tool("lookup_order").run({ order_id: "nw-1001", email: "Alice@Example.com " }, c)) as { order_id: string };
  assert.equal(ok.order_id, "NW-1001"); // case and spaces are tolerated
});

test("start_return re-checks the rules even if the model skips the check", async () => {
  const c = ctx();
  const refused = (await tool("start_return").run(
    { order_id: "NW-1002", email: "bob@example.com", sku: "LT-14", faulty: false, reason: "changed mind" },
    c,
  )) as { error?: string };
  assert.match(refused.error ?? "", /refused/);
  assert.equal(c.orders.get("NW-1002")!.returns.length, 0);

  const started = (await tool("start_return").run(
    { order_id: "NW-1001", email: "alice@example.com", sku: "CB-USB", faulty: false, reason: "not needed" },
    c,
  )) as { return_id?: string };
  assert.match(started.return_id ?? "", /^RMA-\d{6}$/);

  const again = (await tool("start_return").run(
    { order_id: "NW-1001", email: "alice@example.com", sku: "CB-USB", faulty: false, reason: "again" },
    c,
  )) as { error?: string };
  assert.match(again.error ?? "", /already/); // no duplicate returns
});

// ---- The loop ----

// Builds fake Claude replies in the same shape as the real API.
function reply(content: unknown[], stop_reason: string): Anthropic.Message {
  return { id: "msg", type: "message", role: "assistant", model: "fake", content, stop_reason,
           stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } } as unknown as Anthropic.Message;
}

test("loop: runs the requested tool, sends the result back, returns the final answer", async () => {
  const seen: Anthropic.MessageParam[][] = [];
  const script = [
    reply([{ type: "tool_use", id: "call_1", name: "lookup_order", input: { order_id: "NW-1003", email: "alice@example.com" } }], "tool_use"),
    reply([{ type: "text", text: "Your phone case has shipped." }], "end_turn"),
  ];
  const fakeClaude: ModelCall = async ({ messages }) => {
    seen.push(structuredClone(messages));
    return script.shift()!;
  };

  const result = await runAgent({
    system: "test", history: [], userMessage: "Where is my order?", tools, ctx: ctx(), callModel: fakeClaude,
  });

  assert.equal(result.answer, "Your phone case has shipped.");
  assert.equal(result.turns, 2);
  assert.equal(result.steps.length, 1);
  assert.equal(result.steps[0].tool, "lookup_order");

  // Turn 2 must include: user question, Claude's tool request, and our tool result.
  const turn2 = seen[1];
  assert.equal(turn2.length, 3);
  const toolResult = (turn2[2].content as Anthropic.ToolResultBlockParam[])[0];
  assert.equal(toolResult.tool_use_id, "call_1");
  assert.match(String(toolResult.content), /"status":"shipped"/);
});

test("loop: unknown tools and errors go back to the model instead of crashing", async () => {
  const script = [
    reply([{ type: "tool_use", id: "x", name: "delete_everything", input: {} }], "tool_use"),
    reply([{ type: "text", text: "I can't do that." }], "end_turn"),
  ];
  const result = await runAgent({
    system: "test", history: [], userMessage: "hi", tools, ctx: ctx(), callModel: async () => script.shift()!,
  });
  assert.equal(result.steps[0].isError, true);
  assert.equal(result.answer, "I can't do that.");
});

test("loop: stops after maxTurns", async () => {
  const forever: ModelCall = async () =>
    reply([{ type: "tool_use", id: "y", name: "search_help_docs", input: { query: "x" } }], "tool_use");
  const result = await runAgent({
    system: "test", history: [], userMessage: "hi", tools, ctx: ctx(), callModel: forever, maxTurns: 3,
  });
  assert.equal(result.stoppedEarly, true);
  assert.equal(result.turns, 3);
});
