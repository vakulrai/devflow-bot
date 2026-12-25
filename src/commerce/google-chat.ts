// Sends messages to a Google Chat space through an incoming webhook.
//
// Setup (Google Workspace): open the space → space name ▾ → Apps & integrations →
// Webhooks → Add webhook → copy the URL into .env as GOOGLE_CHAT_WEBHOOK_URL.
// Treat that URL like a password: anyone who has it can post into your space.
//
// No URL set? Messages are printed to the terminal instead, so everything still works.

import { trace } from "../rag/debug.js";

export type Notification = {
  kind: "purchase" | "interest";
  urgency: "high" | "normal";
  headline: string;
  details: string;
  suggestedAction: string;
  customerId: number; // used to group messages per customer into one Chat thread
};

export type Notifier = (n: Notification) => Promise<{ delivered: "google_chat" | "teams" | "discord" | "console" }>;

// Google Chat text formatting: *bold*, _italic_, line breaks.
export function formatMessage(n: Notification): string {
  const icon = n.kind === "purchase" ? "🛒" : "👀";
  const label = n.kind === "purchase" ? "Purchase" : "Interest";
  const urgent = n.urgency === "high" ? "  ·  🔥 *High priority*" : "";
  return [
    `${icon} *${label}*${urgent}`,
    `*${n.headline}*`,
    n.details,
    `👉 _Suggested:_ ${n.suggestedAction}`,
  ].join("\n");
}

export function createGoogleChatNotifier(webhookUrl = process.env.GOOGLE_CHAT_WEBHOOK_URL): Notifier {
  return async (n) => {
    const text = formatMessage(n);

    if (!webhookUrl) {
      console.log(`\n──── Google Chat (not configured, printing instead) ────\n${text}\n────────────────────────────────────────────────────────`);
      return { delivered: "console" };
    }

    // threadKey groups all messages about one customer into the same thread.
    const url = new URL(webhookUrl);
    url.searchParams.set("messageReplyOption", "REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD");

    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json; charset=UTF-8" },
      body: JSON.stringify({ text, thread: { threadKey: `customer-${n.customerId}` } }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Google Chat webhook failed: HTTP ${res.status} ${await res.text()}`);

    trace("M5", "google-chat.ts › POST webhook", "message delivered to Google Chat", text);
    return { delivered: "google_chat" };
  };
}
