// MINI VERSION: the whole multi-agent store alert in ONE file, with nothing extra.
// No gate, no secrets, no tests: just the idea.
//
// Run:  npm run mini                  (customer 5 buys 2 × product 121)
//       npm run mini -- 12 78 1       (customer 12 buys 1 × product 78)
//       npm run mini -- --raw         (also print the RAW JSON sent to and received from Claude)
//
// ┌─────────────────────────── HOW TO TRACE IT ────────────────────────────────┐
// │ Every printed step has a label, e.g.  [step 6 · S4]                         │
// │ Search this file for that label (S4) to find the exact line that printed it.│
// │                                                                             │
// │   S1  the purchase event arrives          (bottom of the file: START HERE)  │
// │   S2  an agent receives a question        (inside runAgent)                 │
// │   S3  an agent asks to use a tool         (inside runAgent)                 │
// │   S4  the tool's result goes back to it   (inside runAgent)                 │
// │   S5  an agent gives its final answer     (inside runAgent)                 │
// │                                                                             │
// │ With --raw, two more labels show every call to Claude, exactly as sent:     │
// │   RAW-REQ  what we SEND to messages.create   (system, messages, tools)      │
// │   RAW-RES  what Claude SENDS BACK            (content blocks, stop_reason)  │
// │                                                                             │
// │ Order of execution for one purchase:                                        │
// │   S1 → orchestrator S2 → S3 ask_product_analyst                             │
// │        → JUMP into tool → product analyst S2 → S3/S4 (get_product)          │
// │                                            → S3/S4 (related_products) → S5  │
// │        → JUMP BACK → orchestrator S4                                        │
// │      → S3 ask_customer_analyst → (same pattern) → orchestrator S4           │
// │      → S3 send_notification → S4 → S5  DONE                                 │
// │                                                                             │
// │ Indentation in the output = who is talking:                                 │
// │   no indent = ORCHESTRATOR,  indented = a specialist it asked               │
// └─────────────────────────────────────────────────────────────────────────────┘

import "dotenv/config";
import Anthropic from "@anthropic-ai/sdk";

const claude = new Anthropic(); // reads ANTHROPIC_API_KEY from .env
const MODEL = process.env.CLAUDE_MODEL ?? "claude-sonnet-5-5";
const STORE = "https://dummyjson.com";
const RAW = process.argv.includes("--raw"); // npm run mini -- --raw

// ─── Printing: the "story" ──────────────────────────────────────────────────
// Prints "[step N · LABEL] text" plus the data, indented by depth.
let stepNo = 0;
function show(depth: number, label: string, what: string, data?: unknown) {
  const pad = "    ".repeat(depth);
  console.log(`\n${pad}[step ${++stepNo} · ${label}] ${what}`);
  if (data === undefined) return;
  const text = typeof data === "string" ? data : JSON.stringify(data, null, 2);
  console.log(text.split("\n").map((line) => `${pad}   │ ${line}`).join("\n"));
}

// ─── A tool = a name + what Claude may send + what our code does ────────────
type MiniTool = {
  name: string;
  description: string;
  inputs: Record<string, "integer" | "string">;
  run: (input: Record<string, unknown>) => Promise<unknown>;
};

// ═════════════════════════════════════════════════════════════════════════════
// runAgent: ONE function that runs ANY agent (orchestrator AND specialists).
// Ask Claude → if it wants tools, run them and tell it the results → repeat
// until it answers with text.
// The orchestrator calls this with depth 0; specialists are started from INSIDE
// a tool (see orchestratorTools) with depth 1, so this function runs inside itself.
// ═════════════════════════════════════════════════════════════════════════════
async function runAgent(depth: number, agentName: string, instructions: string, tools: MiniTool[], question: string) {
  // ── S2 ── the agent receives its question
  show(depth, "S2", `${agentName} receives:`, question);
  const conversation: Anthropic.MessageParam[] = [{ role: "user", content: question }];

  for (let turn = 1; turn <= 6; turn++) {
    // Build the request: the rules (system), the WHOLE conversation so far (Claude has
    // no memory between calls), and the descriptions of the tools this agent may ask for.
    const request = {
      model: MODEL,
      max_tokens: 1024,
      system: instructions,
      messages: conversation,
      tools: tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: {
          type: "object" as const,
          properties: Object.fromEntries(Object.entries(t.inputs).map(([k, type]) => [k, { type }])),
          required: Object.keys(t.inputs),
        },
      })),
    };

    // ── RAW-REQ ── (only with --raw) exactly what goes to messages.create.
    // Watch "messages" grow each turn: that array IS the agent's memory.
    // Tool descriptions are shown in full on turn 1, then abbreviated (they never change).
    if (RAW) {
      show(depth, "RAW-REQ", `${agentName} → claude.messages.create(...)  turn ${turn}`, {
        ...request,
        tools: turn === 1 ? request.tools : `(same ${request.tools.length} tools as turn 1: ${tools.map((t) => t.name).join(", ")})`,
      });
    }

    // THE call. One question in, one reply out. Every agent step goes through this line.
    const reply = await claude.messages.create(request);

    // ── RAW-RES ── (only with --raw) exactly what Claude sent back.
    // stop_reason "tool_use" = "run these tools and call me again"; anything else = final answer.
    if (RAW) {
      show(depth, "RAW-RES", `claude.messages.create(...) → ${agentName}  turn ${turn}`, {
        stop_reason: reply.stop_reason,
        content: reply.content,
        usage: reply.usage, // tokens in/out: this is what you pay for
      });
    }

    conversation.push({ role: "assistant", content: reply.content });

    // Claude wrote text instead of asking for a tool → that's its final answer.
    if (reply.stop_reason !== "tool_use") {
      const answer = reply.content.map((b) => (b.type === "text" ? b.text : "")).join("").trim();
      // ── S5 ── the agent's final answer. runAgent returns it to whoever called it:
      //          for the orchestrator → back to the bottom of the file (DONE)
      //          for a specialist     → back into the orchestrator's tool, which then shows S4
      show(depth, "S5", `${agentName} answers:`, answer);
      return answer;
    }

    // Claude asked for one or more tools → run each one and give it the results.
    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const block of reply.content) {
      if (block.type !== "tool_use") continue;

      // ── S3 ── the agent asks for a tool. Claude chose the tool name and the input.
      show(depth, "S3", `${agentName} calls tool "${block.name}" with:`, block.input);

      // ▼ JUMP: into that tool's run() function (productTools, customerTools or
      //   orchestratorTools below). If it's ask_product_analyst / ask_customer_analyst,
      //   that run() starts ANOTHER runAgent: you'll see indented S2...S5 lines next.
      const tool = tools.find((t) => t.name === block.name)!;
      const result = await tool.run(block.input as Record<string, unknown>);
      // ▲ BACK from the tool, with its result.

      // ── S4 ── the tool's result, which is sent back to the agent on the next turn
      show(depth, "S4", `tool "${block.name}" returns to ${agentName}:`, result);
      results.push({ type: "tool_result", tool_use_id: block.id, content: JSON.stringify(result) });
    }
    conversation.push({ role: "user", content: results });
    // ↻ loop: the next turn sends these results to Claude (next S3, or S5)
  }
  return "(stopped after 6 turns)";
}

// ─── Store API: fetch real data, keep only what's useful ───────────────────
const getJson = async (path: string) => (await fetch(STORE + path)).json();

// Tools of the PRODUCT ANALYST. Each run() executes between an S3 and its S4.
const productTools: MiniTool[] = [
  {
    name: "get_product",
    description: "Get a product's title, category, price, discount, rating and stock.",
    inputs: { product_id: "integer" },
    // runs after: [S3] PRODUCT ANALYST calls tool "get_product"  → result printed as S4
    run: async ({ product_id }) => {
      const p = await getJson(`/products/${product_id}`);
      return { title: p.title, category: p.category, price: p.price, discount: p.discountPercentage, rating: p.rating, stock: p.stock };
    },
  },
  {
    name: "related_products",
    description: "List other products in the same category.",
    inputs: { category: "string" },
    // runs after: [S3] PRODUCT ANALYST calls tool "related_products"  → result printed as S4
    run: async ({ category }) => {
      const data = await getJson(`/products/category/${category}?limit=5`);
      return data.products.map((p: any) => ({ id: p.id, title: p.title, price: p.price, rating: p.rating }));
    },
  },
];

// Tools of the CUSTOMER ANALYST. Each run() executes between an S3 and its S4.
const customerTools: MiniTool[] = [
  {
    name: "get_customer",
    description: "Get a customer's name and city.",
    inputs: { customer_id: "integer" },
    // runs after: [S3] CUSTOMER ANALYST calls tool "get_customer"  → result printed as S4
    run: async ({ customer_id }) => {
      const u = await getJson(`/users/${customer_id}`);
      return { name: `${u.firstName} ${u.lastName}`, city: u.address?.city }; // no email/phone on purpose
    },
  },
  {
    name: "get_past_carts",
    description: "Get the totals of the customer's past carts.",
    inputs: { customer_id: "integer" },
    // runs after: [S3] CUSTOMER ANALYST calls tool "get_past_carts"  → result printed as S4
    run: async ({ customer_id }) => {
      const data = await getJson(`/carts/user/${customer_id}`);
      return data.carts.map((c: any) => ({ cart_total: c.total, items: c.totalProducts }));
    },
  },
];

// ─── The ORCHESTRATOR's tools: two of them ARE the specialist agents ───────
const orchestratorTools: MiniTool[] = [
  {
    name: "ask_product_analyst",
    description: "Ask the product analyst a question about a product.",
    inputs: { question: "string" },
    // runs after: [S3] ORCHESTRATOR calls tool "ask_product_analyst"
    // ▼ JUMP: starts a NEW agent by calling runAgent again (depth 1 = indented output).
    //   You'll see: indented S2 → S3/S4 (get_product) → S3/S4 (related_products) → S5
    //   ▲ its S5 answer comes back here and is printed as the orchestrator's S4.
    run: async ({ question }) =>
      runAgent(1, "PRODUCT ANALYST", "You research products with your tools. Reply in 3 short lines: product facts, stock, 2 related products.", productTools, String(question)),
  },
  {
    name: "ask_customer_analyst",
    description: "Ask the customer analyst a question about a customer.",
    inputs: { question: "string" },
    // runs after: [S3] ORCHESTRATOR calls tool "ask_customer_analyst"
    // ▼ JUMP: starts the CUSTOMER ANALYST agent (indented S2 → S3/S4 ×2 → S5),
    //   ▲ whose answer comes back here and is printed as the orchestrator's S4.
    run: async ({ question }) =>
      runAgent(1, "CUSTOMER ANALYST", "You research customers with your tools. Reply in 2 short lines: who they are, total spent, value (HIGH over $5000, MEDIUM $1000-5000, else LOW).", customerTools, String(question)),
  },
  {
    name: "send_notification",
    description: "Post the final alert to the sales team.",
    inputs: { message: "string" },
    // runs after: [S3] ORCHESTRATOR calls tool "send_notification"
    // Posts the message Claude wrote to Discord, then its result is printed as S4.
    run: async ({ message }) => {
      const url = process.env.DISCORD_WEBHOOK_URL;
      if (url) await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ content: message, allowed_mentions: { parse: [] } }) });
      return { sent_to: url ? "Discord" : "nowhere (no DISCORD_WEBHOOK_URL), see the message above" };
    },
  },
];

// ═════════════════════════════════════════════════════════════════════════════
// START HERE: the program begins at this line.
// ═════════════════════════════════════════════════════════════════════════════
const numbers = process.argv.slice(2).filter((a) => a !== "--raw").map(Number);
const [customerId = 5, productId = 121, quantity = 2] = numbers;

// ── S1 ── the purchase event from the store
const event = { type: "purchase", customerId, productId, quantity };
show(0, "S1", "A purchase event arrives from the store:", event);

// ▼ JUMP: into runAgent (top of the file) as the ORCHESTRATOR, depth 0.
//   Everything else happens inside this one call; it returns after the orchestrator's S5.
await runAgent(
  0,
  "ORCHESTRATOR",
  "You are a sales team manager. For each purchase: ask the product analyst and the customer analyst, " +
    "then call send_notification once with a short alert: who bought what, urgency (HIGH if over $500 or a HIGH-value customer, else NORMAL), " +
    "and one suggested follow-up.",
  orchestratorTools,
  `New purchase: customer ${customerId} bought ${quantity} × product ${productId}. Investigate and alert the team.`,
);

console.log(`\nDone in ${stepNo} steps.`);
