// The multi-agent team.
//
//                    ┌──────────────────────┐
//   store event ───► │     ORCHESTRATOR     │  decides what to find out, judges urgency,
//                    │  (runAgent + tools)  │  writes and sends the notification
//                    └───┬──────────┬───────┘
//          ask_product_  │          │  ask_customer_
//          analyst       ▼          ▼  analyst
//            ┌──────────────┐  ┌──────────────┐
//            │   PRODUCT    │  │   CUSTOMER   │   each specialist is its OWN agent:
//            │   ANALYST    │  │   ANALYST    │   own prompt, own tools, own loop
//            └──────┬───────┘  └──────┬───────┘
//          get_product,         get_customer,
//          related_products     get_customer_carts
//
// Pattern: "agents as tools". To the orchestrator, a specialist is just a tool that
// takes a question and returns an answer. Inside, that tool runs a whole agent.
// This is the same idea as sub-agents in the Claude Agent SDK.
//
// Why split at all? Each agent gets a short, focused prompt and only the tools it
// needs. The orchestrator never sees raw API data, only the analysts' summaries,
// which keeps its context small and its decisions clearer.

import { trace } from "../rag/debug.js";
import { runAgent, type ModelCall, type Tool } from "../agent/loop.js";
import type { StoreEvent } from "./events.js";
import type { Notification, Notifier } from "./google-chat.js";
import type { StoreApi } from "./store-api.js";
import { promotions } from "./promotions.js";

// Everything the team's tools can use while handling ONE event.
export type TeamContext = {
  event: StoreEvent;
  store: StoreApi;
  notify: Notifier;
  callModel: ModelCall;
  sent: Notification[]; // notifications sent for this event (max 1)
};

const id = (value: unknown, field: string): number => {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${field} must be a positive integer`);
  return n;
};

// ---------------------------------------------------------------------------
// Specialist 1: Product analyst
// ---------------------------------------------------------------------------

const PRODUCT_ANALYST_PROMPT = [
  "You are the product analyst for an online store's sales team.",
  "Answer the question using your tools. Facts only, no guessing.",
  "Reply in at most 6 short lines covering: product name, price and discount, stock (say LOW STOCK if under 10), rating,",
  "and 2-3 related products from the same category that could be suggested to the customer (name, id, price).",
].join("\n");

const productTools: Tool<TeamContext>[] = [
  {
    definition: {
      name: "get_product",
      description: "Get a product's details: title, category, brand, price, discount, rating, stock.",
      input_schema: { type: "object", properties: { product_id: { type: "integer" } }, required: ["product_id"] },
    },
    run: async (input, ctx) => (await ctx.store.getProduct(id(input.product_id, "product_id"))) ?? { error: "Product not found" },
  },
  {
    definition: {
      name: "related_products",
      description: "List other products in the same category, for upsell or alternatives.",
      input_schema: {
        type: "object",
        properties: {
          category: { type: "string", description: "Category from get_product, e.g. 'smartphones'" },
          exclude_product_id: { type: "integer" },
        },
        required: ["category"],
      },
    },
    run: async (input, ctx) => {
      const exclude = Number(input.exclude_product_id);
      const products = await ctx.store.productsInCategory(String(input.category), 6);
      return products.filter((p) => p.id !== exclude).slice(0, 4);
    },
  },
];

// ---------------------------------------------------------------------------
// Specialist 2: Customer analyst
// ---------------------------------------------------------------------------

const CUSTOMER_ANALYST_PROMPT = [
  "You are the customer analyst for an online store's sales team.",
  "Answer the question using your tools. Facts only, no guessing.",
  "Reply in at most 5 short lines covering: customer name and location, number of past carts, total spent across carts,",
  "what kinds of products they usually buy, and a value tier: HIGH (spent over $5000), MEDIUM ($1000-5000) or NEW/LOW.",
  "Never include contact details.",
].join("\n");

const customerTools: Tool<TeamContext>[] = [
  {
    definition: {
      name: "get_customer",
      description: "Get a customer's name and location (no contact details).",
      input_schema: { type: "object", properties: { customer_id: { type: "integer" } }, required: ["customer_id"] },
    },
    run: async (input, ctx) => (await ctx.store.getCustomer(id(input.customer_id, "customer_id"))) ?? { error: "Customer not found" },
  },
  {
    definition: {
      name: "get_customer_carts",
      description: "Get the customer's past carts: items, quantities and totals.",
      input_schema: { type: "object", properties: { customer_id: { type: "integer" } }, required: ["customer_id"] },
    },
    run: async (input, ctx) => {
      const carts = await ctx.store.getCustomerCarts(id(input.customer_id, "customer_id"));
      return carts.length ? carts : { result: "No past carts: new customer." };
    },
  },
];

// ---------------------------------------------------------------------------
// Specialist 3: Promotions analyst
// ---------------------------------------------------------------------------

const PROMOTIONS_ANALYST_PROMPT = [
  "You are the promotions analyst for the sales team's online store.",
  "Use your tool to get active promotions and only report codes it returned (never invent codes).",
  "Reply with the best 1-2 codes for the product's category, including % off and expiry.",
  "Clearly state if there is no active promotion for the category."
].join("\n");

const promotionTools: Tool<TeamContext>[] = [
  {
    definition: {
      name: "get_active_promotions",
      description: "Get active promotions for a given product category. Use this to find current discounts.",
      input_schema: {
        type: "object",
        properties: { category: { type: "string", description: "Product category, e.g. 'smartphones'" } },
        required: ["category"],
      },
    },
    run: async (input) => {
      // TODO 3: return the promotions that are
      //   a) NOT expired:   expiresAt >= today   (today = new Date().toISOString().slice(0, 10))
      //   b) for this category OR storewide:  p.category === input.category || p.category === null
      // If none match, return { result: "No active promotions for this category." }
      const today = new Date().toISOString().slice(0, 10);
      const activePromotions = promotions.filter(p =>
        p.expiresAt >= today && (p.category === input.category || p.category === null)
      );
      return activePromotions.length ? activePromotions : { result: "No active promotions for this category." };
    },
  },
];

// ---------------------------------------------------------------------------
// The orchestrator and its tools (two of which ARE the specialists)
// ---------------------------------------------------------------------------

// Turns a specialist agent into a tool the orchestrator can call.
function specialistAsTool(opts: {
  toolName: string;
  agentName: string;
  description: string;
  system: string;
  tools: Tool<TeamContext>[];
}): Tool<TeamContext> {
  return {
    definition: {
      name: opts.toolName,
      description: opts.description,
      input_schema: {
        type: "object",
        properties: { question: { type: "string", description: "What you want this specialist to find out" } },
        required: ["question"],
      },
    },
    async run(input, ctx) {
      const question = String(input.question ?? "");
      trace("M3", `orchestrator → ${opts.agentName}`, "hand-off: the orchestrator asks a specialist", question);

      // A whole agent runs here, with its own prompt, tools and loop.
      const result = await runAgent({
        name: opts.agentName,
        system: opts.system,
        history: [],
        userMessage: question,
        tools: opts.tools,
        ctx,
        callModel: ctx.callModel,
        maxTurns: 5,
      });

      trace("M4", `${opts.agentName} → orchestrator`, `specialist finished (${result.steps.length} tool calls), answer handed back`, result.answer);
      return { answer: result.answer, tools_used: result.steps.map((s) => s.tool) };
    },
  };
}

export const ORCHESTRATOR_PROMPT = [
  "You lead a small sales-operations team for an online store. A store event has arrived.",
  "",
  "Your job:",
  "1. Find out what you need from your specialists: ask_product_analyst (product facts, stock, related products)",
  "   and ask_customer_analyst (who the customer is, how valuable). Ask each one clear question; you can ask both at once.",
  "   Use ask_promotions_analyst to check promotions only after ask_product_analyst has learned the product's category;",
  "   ask it about promotions for that category.",
  "2. Decide urgency. HIGH if any of: purchase total over $500, a HIGH-value customer, or LOW STOCK on the product.",
  "   Otherwise NORMAL.",
  "3. Call send_notification exactly once with a short, useful message for the sales team.",
  "   Call skip_notification instead only if there is truly nothing worth telling the team.",
  "",
  "Message style: headline under 80 characters; details of 2-4 short lines with the key numbers;",
  "one concrete suggested action (e.g. a follow-up offer naming a related product). If a promotion applies,",
  "include its code in the suggested action. Never invent a code. No contact details.",
].join("\n");

export const orchestratorTools: Tool<TeamContext>[] = [
  specialistAsTool({
    toolName: "ask_product_analyst",
    agentName: "product-analyst",
    description: "Ask the product analyst about a product: price, discount, stock level, rating, related products.",
    system: PRODUCT_ANALYST_PROMPT,
    tools: productTools,
  }),
  specialistAsTool({
    toolName: "ask_customer_analyst",
    agentName: "customer-analyst",
    description: "Ask the customer analyst about a customer: who they are, past carts, total spend, value tier.",
    system: CUSTOMER_ANALYST_PROMPT,
    tools: customerTools,
  }),
  specialistAsTool({
    toolName: "ask_promotions_analyst",
    agentName: "promotions-analyst",
    description: "Ask the promotions analyst when there is a product category to check for active promotions.x",
    system: PROMOTIONS_ANALYST_PROMPT,
    tools: promotionTools,
  }),
  {
    definition: {
      name: "send_notification",
      description: "Send the final notification to the sales team's chat (Teams or Google Chat). Call once per event.",
      input_schema: {
        type: "object",
        properties: {
          urgency: { type: "string", enum: ["high", "normal"] },
          headline: { type: "string" },
          details: { type: "string" },
          suggested_action: { type: "string" },
        },
        required: ["urgency", "headline", "details", "suggested_action"],
      },
    },
    async run(input, ctx) {
      // Rules the model can't talk its way around: one message per event, sane lengths.
      if (ctx.sent.length > 0) return { error: "A notification was already sent for this event. Do not send another." };
      const notification: Notification = {
        kind: ctx.event.type === "purchase" ? "purchase" : "interest",
        urgency: input.urgency === "high" ? "high" : "normal",
        headline: String(input.headline ?? "").slice(0, 120),
        details: String(input.details ?? "").slice(0, 800),
        suggestedAction: String(input.suggested_action ?? "").slice(0, 300),
        customerId: ctx.event.customerId,
      };
      const { delivered } = await ctx.notify(notification);
      ctx.sent.push(notification);
      return { delivered, ok: true };
    },
  },
  {
    definition: {
      name: "skip_notification",
      description: "Decide not to notify the team about this event, with a reason.",
      input_schema: { type: "object", properties: { reason: { type: "string" } }, required: ["reason"] },
    },
    run: async (input) => ({ skipped: true, reason: String(input.reason ?? "") }),
  },
];
