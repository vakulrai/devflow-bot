// Store events: what the shop sends us (like Shopify's "orders/create" webhook,
// or tracking events from the website).
//
// The gate decides which events are worth waking the AI agents for.
// Purchases always are. A single product view is noise: only REPEATED interest counts.
// This is plain code, not AI: cheap, instant and predictable. Same idea as
// Lesson 2's minScore check: don't pay for an LLM call you don't need.

export type StoreEvent = {
  id: string; // unique per event, used to ignore duplicates (webhooks can be delivered twice)
  type: "purchase" | "product_view" | "add_to_cart" | "wishlist";
  customerId: number;
  productId: number;
  quantity?: number; // purchases and add_to_cart
  at?: string; // ISO time; defaults to now
};

const TYPES = ["purchase", "product_view", "add_to_cart", "wishlist"] as const;

// Never trust incoming JSON: check every field.
export function parseEvent(body: unknown): StoreEvent | string {
  if (typeof body !== "object" || body === null) return "body must be a JSON object";
  const e = body as Record<string, unknown>;
  if (typeof e.id !== "string" || !e.id) return "id must be a non-empty string";
  if (!TYPES.includes(e.type as StoreEvent["type"])) return `type must be one of ${TYPES.join(", ")}`;
  if (!Number.isInteger(e.customerId) || (e.customerId as number) <= 0) return "customerId must be a positive integer";
  if (!Number.isInteger(e.productId) || (e.productId as number) <= 0) return "productId must be a positive integer";
  if (e.quantity !== undefined && (!Number.isInteger(e.quantity) || (e.quantity as number) <= 0)) return "quantity must be a positive integer";
  return {
    id: e.id,
    type: e.type as StoreEvent["type"],
    customerId: e.customerId as number,
    productId: e.productId as number,
    quantity: e.quantity as number | undefined,
    at: typeof e.at === "string" ? e.at : new Date().toISOString(),
  };
}

export type GateDecision =
  | { pass: true; reason: string; signals: string[] }
  | { pass: false; reason: string };

// Remembers recent interest per customer+product, in memory.
// (Lesson 4+ would keep this in Postgres or Redis so it survives restarts.)
export class InterestGate {
  private seenEventIds = new Set<string>();
  private signals = new Map<string, { type: StoreEvent["type"]; at: number }[]>();
  private alreadyNotified = new Set<string>();

  constructor(
    private opts = { viewsNeeded: 3, windowMinutes: 60 },
    private now = () => Date.now(),
  ) {}

  check(event: StoreEvent): GateDecision {
    if (this.seenEventIds.has(event.id)) return { pass: false, reason: `duplicate event ${event.id}, ignored` };
    this.seenEventIds.add(event.id);

    if (event.type === "purchase") {
      return { pass: true, reason: "purchases always notify", signals: [`purchase x${event.quantity ?? 1}`] };
    }

    const key = `${event.customerId}:${event.productId}`;
    const cutoff = this.now() - this.opts.windowMinutes * 60_000;
    const recent = (this.signals.get(key) ?? []).filter((s) => s.at >= cutoff);
    recent.push({ type: event.type, at: this.now() });
    this.signals.set(key, recent);

    // Interest about this product was already reported in this window: don't spam the team.
    if (this.alreadyNotified.has(key)) return { pass: false, reason: "interest already reported for this customer + product" };

    const views = recent.filter((s) => s.type === "product_view").length;
    const strong = recent.find((s) => s.type === "add_to_cart" || s.type === "wishlist");
    const summary = recent.map((s) => s.type);

    if (strong) {
      this.alreadyNotified.add(key);
      return { pass: true, reason: `strong interest: ${strong.type}`, signals: summary };
    }
    if (views >= this.opts.viewsNeeded) {
      this.alreadyNotified.add(key);
      return { pass: true, reason: `${views} views within ${this.opts.windowMinutes} min`, signals: summary };
    }
    return { pass: false, reason: `only ${views}/${this.opts.viewsNeeded} views so far, waiting for more interest` };
  }
}
