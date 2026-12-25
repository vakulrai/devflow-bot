// Lesson 1: a GitHub webhook receiver in Node + TypeScript.
//
// PHP mental model:  every request boots the app, runs, and dies.
// Node mental model: this file runs ONCE, the process stays alive,
//                    and every request is just a function call on the same process.
// So anything at top level (config, clients, caches) is shared by all requests.

import "dotenv/config";
import express, { type Request, type Response } from "express";
import { createHmac, timingSafeEqual } from "node:crypto";
import { createAnswerer, type ChatMessage } from "./rag/answer.js";
import { claudeLlm } from "./rag/claude.js";
import { trace } from "./rag/debug.js";
import { embed } from "./rag/embed.js";
import { INDEX_PATH, VectorStore } from "./rag/store.js";
import { buildSystemPrompt, callClaude } from "./agent/agent.js";
import { runAgent } from "./agent/loop.js";
import { createOrderDb } from "./agent/orders.js";
import { tools, type ToolContext } from "./agent/tools.js";
import { InterestGate, parseEvent } from "./commerce/events.js";
import { createNotifier } from "./commerce/notifiers.js";
import { handleStoreEvent, type PipelineResult } from "./commerce/pipeline.js";
import { dummyJsonStore } from "./commerce/store-api.js";

const PORT = Number(process.env.PORT ?? 3000);
const SECRET = process.env.GITHUB_WEBHOOK_SECRET;
if (!SECRET) {
  // Fail fast at startup, not on the first request.
  throw new Error("GITHUB_WEBHOOK_SECRET is not set. Copy .env.example to .env");
}

const app = express();

// Like Drupal's route + controller, but in one line.
app.get("/health", (_req, res) => {
  res.json({ ok: true, uptimeSeconds: Math.round(process.uptime()) });
});

// GitHub signs the RAW request body. If we let Express parse JSON first,
// we lose the exact bytes and the signature check fails. So we ask for the raw Buffer.
app.post(
  "/webhooks/github",
  express.raw({ type: "application/json" }),
  (req: Request, res: Response) => {
    const rawBody = req.body as Buffer;
    const signature = req.header("x-hub-signature-256");

    if (!isValidSignature(rawBody, signature)) {
      res.status(401).json({ error: "invalid signature" });
      return;
    }

    const event = req.header("x-github-event") ?? "unknown";
    const deliveryId = req.header("x-github-delivery") ?? "unknown";
    const payload = JSON.parse(rawBody.toString("utf8"));

    // Webhook rule #1: answer fast (GitHub times out after 10s), do the work after.
    res.status(202).json({ received: true });

    // Not awaited on purpose: the response is already sent.
    handleEvent(event, deliveryId, payload).catch((err) => {
      // Without this .catch, a failed promise becomes an "unhandledRejection"
      // and can crash the whole process: every user, not just this request.
      console.error(`[${deliveryId}] failed to handle ${event}:`, err);
    });
  },
);

function isValidSignature(body: Buffer, header: string | undefined): boolean {
  if (!header?.startsWith("sha256=")) return false;
  const expected = "sha256=" + createHmac("sha256", SECRET!).update(body).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(header);
  // Constant-time compare, same idea as PHP's hash_equals().
  return a.length === b.length && timingSafeEqual(a, b);
}

// Minimal types for the fields we use. GitHub sends far more.
type PullRequestPayload = {
  action: string;
  pull_request: { title: string; html_url: string; user: { login: string } };
  repository: { full_name: string };
};

async function handleEvent(event: string, deliveryId: string, payload: unknown) {
  switch (event) {
    case "ping":
      console.log(`[${deliveryId}] ping received, webhook is wired up`);
      break;

    case "pull_request": {
      const pr = payload as PullRequestPayload;
      console.log(
        `[${deliveryId}] PR ${pr.action}: "${pr.pull_request.title}" ` +
          `by ${pr.pull_request.user.login} in ${pr.repository.full_name}`,
      );
      // Lesson 2: send this to Slack instead of console.log.
      break;
    }

    default:
      console.log(`[${deliveryId}] ignoring event: ${event}`);
  }
}

// ---------------------------------------------------------------------------
// Lesson 2: RAG chatbot over the docs/ folder
// ---------------------------------------------------------------------------

// The chat page (public/index.html) is served as a static file.
app.use(express.static("public"));

// Load the index once at startup. Top-level await works because this is an ES module.
const store = await VectorStore.load(INDEX_PATH).catch(() => null);
const answer = store ? createAnswerer({ store, embed, llm: claudeLlm }) : null;
if (store) {
  trace(4, "server.ts › VectorStore.load(INDEX_PATH)", `loaded ${store.items.length} chunks from ${INDEX_PATH} into memory`, store.items.map((c) => c.id).join(", "));
}
if (!store) console.warn(`No ${INDEX_PATH} yet: run "npm run ingest" to enable /chat`);
else if (!process.env.ANTHROPIC_API_KEY) console.warn("ANTHROPIC_API_KEY is not set: /chat will fail");

app.post("/chat", express.json({ limit: "20kb" }), async (req: Request, res: Response) => {
  if (!answer) {
    res.status(503).json({ error: 'Knowledge base not built. Run "npm run ingest".' });
    return;
  }

  // Never trust the browser: validate everything that comes in.
  const { question, history } = req.body ?? {};
  trace(5, "index.html → POST /chat", "request received by server.ts app.post(\"/chat\")", req.body);
  if (typeof question !== "string" || !question.trim() || question.length > 1000) {
    res.status(400).json({ error: "question must be a non-empty string under 1000 characters" });
    return;
  }

  // Express 4 doesn't catch errors from async handlers: an unhandled rejection here
  // would leave the request hanging. So every async route gets its own try/catch.
  try {
    const cleaned = cleanHistory(history);
    trace(6, "server.ts › cleanHistory()", `valid question, ${cleaned.length} history message(s) → calling answer()`);
    const result = await answer(question.trim(), cleaned);
    res.json(result);
    trace(13, "server.ts › res.json()", "answer sent to the browser (open F12 → Console there to see it arrive)");
  } catch (err) {
    console.error("chat failed:", err);
    res.status(502).json({ error: "The assistant is unavailable right now. Please try again." });
  }
});

function cleanHistory(value: unknown): ChatMessage[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (m): m is ChatMessage =>
        (m?.role === "user" || m?.role === "assistant") &&
        typeof m.content === "string" &&
        m.content.length <= 2000,
    )
    .slice(-6);
}

// ---------------------------------------------------------------------------
// Lesson 3: support agent with tools (chat page: /agent.html)
// ---------------------------------------------------------------------------

// In-memory mock orders. Returns you start are kept until the server restarts.
const orders = createOrderDb();

// The agent reuses Lesson 2's search as one of its tools.
const searchDocs: ToolContext["searchDocs"] = async (query) => {
  if (!store) return [];
  const [vector] = await embed([query]);
  return store
    .search(vector, 3)
    .filter((hit) => hit.score >= 0.3)
    .map((hit) => ({ source: hit.chunk.source, heading: hit.chunk.heading, text: hit.chunk.text }));
};

app.post("/agent", express.json({ limit: "20kb" }), async (req: Request, res: Response) => {
  const { message, history } = req.body ?? {};
  if (typeof message !== "string" || !message.trim() || message.length > 1000) {
    res.status(400).json({ error: "message must be a non-empty string under 1000 characters" });
    return;
  }
  trace("A1", "agent.html → POST /agent", "request received by server.ts app.post(\"/agent\")", req.body);

  try {
    const result = await runAgent({
      system: buildSystemPrompt(),
      history: cleanHistory(history),
      userMessage: message.trim(),
      tools,
      ctx: { orders, searchDocs },
      callModel: callClaude,
    });
    res.json(result);
  } catch (err) {
    console.error("agent failed:", err);
    res.status(502).json({ error: "The agent is unavailable right now. Please try again." });
  }
});

// ---------------------------------------------------------------------------
// Product integration MVP: multi-agent store notifications → Teams / Google Chat
// ---------------------------------------------------------------------------

const gate = new InterestGate();
const { notify: notifyTeam, channel: notifyChannel } = createNotifier();
const activity: PipelineResult[] = []; // last 50 results, newest first (in memory)
console.log(`Store notifications go to: ${notifyChannel}`);

// The store calls this webhook for each event (purchase, view, add to cart, wishlist).
app.post("/store/events", express.json({ limit: "10kb" }), (req: Request, res: Response) => {
  // Optional shared secret, so only your store can post events.
  const expected = process.env.STORE_WEBHOOK_SECRET;
  if (expected && !safeEqual(req.header("x-store-secret") ?? "", expected)) {
    res.status(401).json({ error: "invalid store secret" });
    return;
  }

  const event = parseEvent(req.body);
  if (typeof event === "string") {
    res.status(400).json({ error: event });
    return;
  }

  // Lesson 1 rule: answer the webhook fast, do the slow AI work afterwards.
  res.status(202).json({ received: true, id: event.id });

  handleStoreEvent(event, { gate, store: dummyJsonStore, notify: notifyTeam, callModel: callClaude })
    .then((result) => record(result))
    .catch((err) => {
      console.error(`[${event.id}] store event failed:`, err);
      record({ eventId: event.id, type: event.type, status: "failed", reason: String(err?.message ?? err), finishedAt: new Date().toISOString() });
    });
});

// What happened to recent events (handy while testing; would need auth in production).
app.get("/store/activity", (_req, res) => {
  res.json(activity);
});

function record(result: PipelineResult) {
  activity.unshift(result);
  activity.length = Math.min(activity.length, 50);
  console.log(`[store] ${result.eventId} ${result.type} → ${result.status}: ${result.reason}`);
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

app.listen(PORT, () => {
  console.log(`devflow-bot listening on http://localhost:${PORT}`);
});
