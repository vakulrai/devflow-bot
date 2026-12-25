// The agent's tools: what it is ALLOWED to do in the world.
//
// Each tool has two halves:
//   definition -> sent to Claude: name, description, JSON schema of the inputs.
//                 Claude reads the description to decide WHEN to use the tool.
//   run()      -> your code. Claude never runs anything itself; it only asks.
//
// Golden rule: the model is untrusted input. Every run() checks permissions and
// business rules itself, even if the prompt already told the model the rules.

import type { Tool } from "./loop.js";
import { daysSince, type Order, type OrderItem } from "./orders.js";

export type ToolContext = {
  orders: Map<string, Order>;
  searchDocs: (query: string) => Promise<{ source: string; heading: string; text: string }[]>;
  today?: Date;
};

export type AgentTool = Tool<ToolContext>;

const NOT_FOUND = { error: "No order found with that order number and email." };

// Identity check: order number AND the email on it must match.
// Same error for "wrong email" and "no such order", so nobody can probe which orders exist.
function findOrder(ctx: ToolContext, input: Record<string, unknown>): Order | null {
  const id = String(input.order_id ?? "").trim().toUpperCase();
  const email = String(input.email ?? "").trim().toLowerCase();
  const order = ctx.orders.get(id);
  return order && order.email === email ? order : null;
}

// Business rules from docs/returns.md, written as code. Exported so tests can check them.
export function checkEligibility(
  order: Order,
  item: OrderItem,
  faulty: boolean,
  today = new Date(),
): { eligible: boolean; reason: string } {
  if (order.status !== "delivered" || !order.deliveredAt) {
    return { eligible: false, reason: "The order hasn't been delivered yet." };
  }
  if (item.category === "gift_card") return { eligible: false, reason: "Gift cards cannot be returned." };
  if (item.finalSale) return { eligible: false, reason: "Final sale items cannot be returned." };
  if (order.returns.some((r) => r.sku === item.sku)) {
    return { eligible: false, reason: "A return has already been started for this item." };
  }
  const days = daysSince(order.deliveredAt, today);
  if (days > 30) return { eligible: false, reason: `Delivered ${days} days ago; the return window is 30 days.` };
  if (item.category === "headphones" && item.opened && !faulty) {
    return { eligible: false, reason: "Opened headphones can only be returned if faulty (hygiene policy)." };
  }
  return { eligible: true, reason: `Eligible: delivered ${days} days ago, within the 30-day window.` };
}

const orderAndEmail = {
  order_id: { type: "string", description: "Order number, e.g. NW-1001" },
  email: { type: "string", description: "Email address used for the order" },
} as const;

export const tools: AgentTool[] = [
  {
    definition: {
      name: "lookup_order",
      description:
        "Get an order's status, delivery date and items. Requires BOTH the order number and the customer's email. Ask the customer for any that are missing; never guess them.",
      input_schema: { type: "object", properties: { ...orderAndEmail }, required: ["order_id", "email"] },
    },
    async run(input, ctx) {
      const order = findOrder(ctx, input);
      if (!order) return NOT_FOUND;
      return {
        order_id: order.id,
        status: order.status,
        delivered_at: order.deliveredAt ?? null,
        days_since_delivery: order.deliveredAt ? daysSince(order.deliveredAt, ctx.today) : null,
        items: order.items.map(({ sku, name, price, opened, finalSale }) => ({
          sku, name, price, opened, final_sale: Boolean(finalSale),
        })),
        returns: order.returns,
      };
    },
  },
  {
    definition: {
      name: "check_return_eligibility",
      description:
        "Check whether one item from an order can be returned under store policy. Always call this before start_return.",
      input_schema: {
        type: "object",
        properties: {
          ...orderAndEmail,
          sku: { type: "string", description: "SKU of the item, from lookup_order" },
          faulty: { type: "boolean", description: "True if the customer says the item is defective" },
        },
        required: ["order_id", "email", "sku", "faulty"],
      },
    },
    async run(input, ctx) {
      const order = findOrder(ctx, input);
      if (!order) return NOT_FOUND;
      const item = order.items.find((i) => i.sku === input.sku);
      if (!item) return { error: `Item ${input.sku} is not in order ${order.id}.` };
      return { sku: item.sku, ...checkEligibility(order, item, Boolean(input.faulty), ctx.today) };
    },
  },
  {
    definition: {
      name: "start_return",
      description:
        "Start a return and email the customer a prepaid label. Only call this after check_return_eligibility said eligible AND the customer clearly confirmed they want to go ahead.",
      input_schema: {
        type: "object",
        properties: {
          ...orderAndEmail,
          sku: { type: "string" },
          faulty: { type: "boolean" },
          reason: { type: "string", description: "Customer's reason, in a few words" },
        },
        required: ["order_id", "email", "sku", "faulty", "reason"],
      },
    },
    async run(input, ctx) {
      const order = findOrder(ctx, input);
      if (!order) return NOT_FOUND;
      const item = order.items.find((i) => i.sku === input.sku);
      if (!item) return { error: `Item ${input.sku} is not in order ${order.id}.` };

      // Re-check the rules here. Never trust that the model called the check first.
      const check = checkEligibility(order, item, Boolean(input.faulty), ctx.today);
      if (!check.eligible) return { error: `Return refused: ${check.reason}` };

      const record = {
        returnId: `RMA-${Math.floor(100000 + Math.random() * 900000)}`,
        sku: item.sku,
        reason: String(input.reason ?? "").slice(0, 200),
        createdAt: new Date().toISOString(),
      };
      order.returns.push(record);
      return {
        return_id: record.returnId,
        message: `Return started for ${item.name}. A prepaid label has been emailed to ${order.email}.`,
      };
    },
  },
  {
    definition: {
      name: "search_help_docs",
      description:
        "Search the store's help documentation (returns, refunds, shipping, warranty). Use it for any policy question instead of answering from memory.",
      input_schema: {
        type: "object",
        properties: { query: { type: "string", description: "What to look up" } },
        required: ["query"],
      },
    },
    async run(input, ctx) {
      const results = await ctx.searchDocs(String(input.query ?? ""));
      return results.length ? results : { result: "Nothing relevant found in the help docs." };
    },
  },
  {
    definition: {
      name: "track_shipment",
      description: "Get shipping and tracking details for an order: carrier, tracking number and estimated delivery date. Use for questions like 'where is my order/parcel/package' or 'when will it arrive'. Requires the order number and the customer's email.",
      input_schema: { type: "object", properties: { ...orderAndEmail }, required: ["order_id", "email"] },
    },
    async run(input, ctx) {
      const order = findOrder(ctx, input);
      if (!order) return NOT_FOUND;
      if (order.status === "processing") return { status: "processing", message: "This order hasn't shipped yet, so there's no tracking number." };

      let estimatedDelivery: string | null;
      if (order.status === 'shipped') {
        const today = ctx.today ?? new Date();
        const deliveryDate = new Date(today);
        deliveryDate.setDate(deliveryDate.getDate() + 2);
        estimatedDelivery = deliveryDate.toISOString().slice(0, 10);
      } else if (order.status === 'delivered') {
        estimatedDelivery = order.deliveredAt ?? null;
      } else {
        estimatedDelivery = null;
      }

      return {
        carrier: "UPS",
        tracking_number: "1Z" + order.id.replace("NW-", "") + "US",
        status: order.status,
        estimated_delivery: estimatedDelivery,
      };
    },
  },
];
