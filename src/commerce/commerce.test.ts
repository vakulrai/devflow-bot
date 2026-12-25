// Tests for the product integration MVP: the gate, the message format, and the full
// multi-agent flow with a scripted fake Claude, a fake store API and a fake notifier.

import assert from "node:assert/strict";
import { test } from "node:test";
import type Anthropic from "@anthropic-ai/sdk";
import type { ModelCall } from "../agent/loop.js";
import { InterestGate, parseEvent, type StoreEvent } from "./events.js";
import { formatMessage, type Notification, type Notifier } from "./google-chat.js";
import { handleStoreEvent } from "./pipeline.js";
import { createNotifier } from "./notifiers.js";
import { buildTeamsCard, createTeamsNotifier } from "./teams.js";
import { buildDiscordMessage, createDiscordNotifier } from "./discord.js";
import type { StoreApi } from "./store-api.js";

const ev = (over: Partial<StoreEvent>): StoreEvent => ({ id: crypto.randomUUID(), type: "product_view", customerId: 5, productId: 121, ...over });

// ---- Gate ----

test("gate: purchases pass, single views wait, 3 views pass once, duplicates ignored", () => {
  const gate = new InterestGate();
  assert.equal(gate.check(ev({ type: "purchase", quantity: 1 })).pass, true);

  assert.equal(gate.check(ev({})).pass, false); // view 1
  assert.equal(gate.check(ev({})).pass, false); // view 2
  assert.equal(gate.check(ev({})).pass, true); // view 3 → interest
  assert.equal(gate.check(ev({})).pass, false); // already reported, no spam

  const dup = ev({ type: "purchase", id: "same-id" });
  assert.equal(gate.check(dup).pass, true);
  assert.match((gate.check(dup) as { reason: string }).reason, /duplicate/);
});

test("gate: add to cart passes at once; old views expire", () => {
  let now = 0;
  const gate = new InterestGate({ viewsNeeded: 3, windowMinutes: 60 }, () => now);
  assert.equal(gate.check(ev({ type: "add_to_cart", productId: 1 })).pass, true);

  gate.check(ev({ productId: 2 }));
  gate.check(ev({ productId: 2 }));
  now += 61 * 60_000; // more than an hour later
  assert.equal(gate.check(ev({ productId: 2 })).pass, false); // the earlier 2 views expired
});

test("parseEvent rejects bad input", () => {
  assert.equal(typeof parseEvent({ id: "1", type: "refund", customerId: 1, productId: 1 }), "string");
  assert.equal(typeof parseEvent({ id: "1", type: "purchase", customerId: -3, productId: 1 }), "string");
  assert.equal(typeof parseEvent({ id: "1", type: "purchase", customerId: 1, productId: 1 }), "object");
});

test("formatMessage builds a Google Chat message", () => {
  const text = formatMessage({ kind: "purchase", urgency: "high", headline: "H", details: "D", suggestedAction: "S", customerId: 1 });
  assert.match(text, /🛒 \*Purchase\*.*High priority/);
  assert.match(text, /\*H\*\nD\n👉 _Suggested:_ S/);
});

// ---- Full multi-agent flow ----

function reply(content: unknown[], stop_reason: string): Anthropic.Message {
  return { id: "m", type: "message", role: "assistant", model: "fake", content, stop_reason,
           stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } } as unknown as Anthropic.Message;
}
const toolUse = (id: string, name: string, input: object) => ({ type: "tool_use", id, name, input });
const text = (t: string) => ({ type: "text", text: t });

const fakeStore: StoreApi = {
  getProduct: async (id) => ({ id, title: "Phone X", category: "smartphones", brand: "Acme", price: 699, discountPercentage: 5, rating: 4.6, stock: 7 }),
  searchProducts: async () => [],
  productsInCategory: async () => [
    { id: 122, title: "Phone Case", category: "smartphones", brand: null, price: 19, discountPercentage: 0, rating: 4.2, stock: 50 },
  ],
  getCustomer: async (id) => ({ id, name: "Emily Johnson", city: "Phoenix", country: "United States" }),
  getCustomerCarts: async () => [{ id: 1, total: 6200, items: [{ productId: 3, title: "Laptop", quantity: 1 }] }],
};

// Fake Claude: each agent (recognised by its system prompt) follows its own script.
function scriptedClaude() {
  const scripts: Record<string, Anthropic.Message[]> = {
    orchestrator: [
      reply([
        toolUse("o1", "ask_product_analyst", { question: "Facts on product 121?" }),
        toolUse("o2", "ask_customer_analyst", { question: "Who is customer 5?" }),
      ], "tool_use"),
      reply([toolUse("o3", "send_notification", {
        urgency: "high", headline: "Emily bought 2× Phone X ($1,398)", details: "LOW STOCK: 7 left. HIGH-value customer.",
        suggested_action: "Offer a Phone Case (id 122) at 10% off.",
      })], "tool_use"),
      reply([text("Notification sent.")], "end_turn"),
    ],
    product: [
      reply([toolUse("p1", "get_product", { product_id: 121 })], "tool_use"),
      reply([toolUse("p2", "related_products", { category: "smartphones", exclude_product_id: 121 })], "tool_use"),
      reply([text("Phone X, $699, LOW STOCK (7). Related: Phone Case (122, $19).")], "end_turn"),
    ],
    customer: [
      reply([toolUse("c1", "get_customer", { customer_id: 5 }), toolUse("c2", "get_customer_carts", { customer_id: 5 })], "tool_use"),
      reply([text("Emily Johnson, Phoenix. 1 cart, $6,200. HIGH value.")], "end_turn"),
    ],
  };
  const calls: string[] = [];
  const callModel: ModelCall = async ({ system }) => {
    const who = system.includes("product analyst") ? "product" : system.includes("customer analyst") ? "customer" : "orchestrator";
    calls.push(who);
    const next = scripts[who].shift();
    if (!next) throw new Error(`no scripted reply left for ${who}`);
    return next;
  };
  return { callModel, calls };
}

test("multi-agent: orchestrator consults both specialists, then sends exactly one notification", async () => {
  const sent: Notification[] = [];
  const notify: Notifier = async (n) => { sent.push(n); return { delivered: "console" }; };
  const { callModel, calls } = scriptedClaude();

  const result = await handleStoreEvent(ev({ type: "purchase", quantity: 2 }), { gate: new InterestGate(), store: fakeStore, notify, callModel });

  assert.equal(result.status, "notified");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].kind, "purchase");
  assert.equal(sent[0].urgency, "high");
  assert.equal(sent[0].customerId, 5);
  assert.deepEqual(result.orchestratorSteps?.map((s) => s.tool), ["ask_product_analyst", "ask_customer_analyst", "send_notification"]);
  assert.equal(result.modelCalls, 8); // 3 orchestrator + 3 product + 2 customer
  assert.deepEqual([...new Set(calls)].sort(), ["customer", "orchestrator", "product"]);
});

test("multi-agent: a second send_notification is refused by code", async () => {
  const sent: Notification[] = [];
  const notify: Notifier = async (n) => { sent.push(n); return { delivered: "console" }; };
  const n = { urgency: "normal", headline: "h", details: "d", suggested_action: "s" };
  const script = [
    reply([toolUse("a", "send_notification", n)], "tool_use"),
    reply([toolUse("b", "send_notification", n)], "tool_use"),
    reply([text("done")], "end_turn"),
  ];
  const result = await handleStoreEvent(ev({ type: "purchase" }), {
    gate: new InterestGate(), store: fakeStore, notify, callModel: async () => script.shift()!,
  });
  assert.equal(sent.length, 1);
  assert.deepEqual(result.orchestratorSteps?.map((s) => s.isError), [false, true]);
});

test("gate stops single views before any AI is called", async () => {
  let modelCalled = false;
  const result = await handleStoreEvent(ev({}), {
    gate: new InterestGate(), store: fakeStore, notify: async () => ({ delivered: "console" }),
    callModel: async () => { modelCalled = true; throw new Error("should not be called"); },
  });
  assert.equal(result.status, "ignored");
  assert.equal(modelCalled, false);
});

// ---- Teams ----

const sample: Notification = {
  kind: "interest", urgency: "high", headline: "Emily viewed Phone X 3 times", details: "LOW STOCK: 7 left",
  suggestedAction: "Send a 5% code", customerId: 5,
};

test("Teams: builds an Adaptive Card the Workflows webhook accepts", () => {
  const card = buildTeamsCard(sample);
  assert.equal(card.type, "message");
  assert.equal(card.attachments[0].contentType, "application/vnd.microsoft.card.adaptive");
  const texts = card.attachments[0].content.body.map((b) => b.text);
  assert.match(texts[0], /Interest.*High priority/);
  assert.equal(texts[1], "Emily viewed Phone X 3 times");
  assert.match(texts[3], /Suggested:\*\* Send a 5% code/);
});

test("Teams: posts the card to the webhook URL and reports errors", async () => {
  const requests: { url: string; body: unknown }[] = [];
  const okFetch = (async (url: string, init: RequestInit) => {
    requests.push({ url, body: JSON.parse(String(init.body)) });
    return new Response(null, { status: 202 });
  }) as unknown as typeof fetch;
  const result = await createTeamsNotifier("https://example.test/hook", okFetch)(sample);
  assert.equal(result.delivered, "teams");
  assert.equal(requests[0].url, "https://example.test/hook");
  assert.deepEqual(requests[0].body, buildTeamsCard(sample));

  const failFetch = (async () => new Response("bad", { status: 400 })) as unknown as typeof fetch;
  await assert.rejects(createTeamsNotifier("https://example.test/hook", failFetch)(sample), /HTTP 400/);
});

test("createNotifier picks the channel from .env", () => {
  assert.equal(createNotifier({ NOTIFY_CHANNEL: "teams", TEAMS_WEBHOOK_URL: "https://t" }).channel, "teams");
  assert.match(createNotifier({ NOTIFY_CHANNEL: "teams" }).channel, /console.*TEAMS_WEBHOOK_URL is empty/);
  assert.equal(createNotifier({ GOOGLE_CHAT_WEBHOOK_URL: "https://g" }).channel, "google_chat");
  assert.equal(createNotifier({ TEAMS_WEBHOOK_URL: "https://t", GOOGLE_CHAT_WEBHOOK_URL: "https://g" }).channel, "teams");
  assert.equal(createNotifier({}).channel, "console");
  assert.equal(createNotifier({ NOTIFY_CHANNEL: "discord", DISCORD_WEBHOOK_URL: "https://d" }).channel, "discord");
  assert.match(createNotifier({ NOTIFY_CHANNEL: "discord" }).channel, /DISCORD_WEBHOOK_URL is empty/);
});

// ---- Discord ----

test("Discord: builds an embed, blocks @everyone pings, posts to the webhook", async () => {
  const msg = buildDiscordMessage({ ...sample, details: "@everyone look" });
  assert.deepEqual(msg.allowed_mentions, { parse: [] });
  assert.equal(msg.embeds[0].title, "Emily viewed Phone X 3 times");
  assert.match(msg.embeds[0].author.name, /Interest.*High priority/);
  assert.equal(msg.embeds[0].footer.text, "Customer #5");

  let posted: unknown;
  const okFetch = (async (_url: string, init: RequestInit) => {
    posted = JSON.parse(String(init.body));
    return new Response(null, { status: 204 });
  }) as unknown as typeof fetch;
  assert.equal((await createDiscordNotifier("https://example.test/d", okFetch)(sample)).delivered, "discord");
  assert.equal((posted as { username: string }).username, "Store alerts");

  const failFetch = (async () => new Response("Unknown Webhook", { status: 404 })) as unknown as typeof fetch;
  await assert.rejects(createDiscordNotifier("https://example.test/d", failFetch)(sample), /HTTP 404/);
});
