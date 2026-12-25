// Sends notifications to a Discord channel through a webhook. Free, works with any account.
//
// Setup: Discord → your server → hover the channel → ⚙ Edit Channel → Integrations →
// Webhooks → New Webhook → Copy Webhook URL. Put it in .env as DISCORD_WEBHOOK_URL.
// Treat it like a password: anyone who has it can post to the channel.
//
// Discord shows rich messages as "embeds": a coloured card with a title, text and fields.

import { trace } from "../rag/debug.js";
import type { Notification, Notifier } from "./google-chat.js";

const RED = 0xe5484d;
const BLUE = 0x3b82f6;

export function buildDiscordMessage(n: Notification) {
  const icon = n.kind === "purchase" ? "🛒" : "👀";
  const label = n.kind === "purchase" ? "Purchase" : "Interest";
  return {
    username: "Store alerts",
    // Never let model-written text ping @everyone or @here.
    allowed_mentions: { parse: [] as string[] },
    embeds: [
      {
        author: { name: `${icon} ${label}${n.urgency === "high" ? "  ·  🔥 High priority" : ""}` },
        title: n.headline.slice(0, 256),
        description: n.details.slice(0, 4000),
        color: n.urgency === "high" ? RED : BLUE,
        fields: [{ name: "👉 Suggested", value: n.suggestedAction.slice(0, 1024) || "-" }],
        footer: { text: `Customer #${n.customerId}` },
        timestamp: new Date().toISOString(),
      },
    ],
  };
}

export function createDiscordNotifier(webhookUrl: string, fetchImpl: typeof fetch = fetch): Notifier {
  return async (n) => {
    const res = await fetchImpl(webhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(buildDiscordMessage(n)),
      signal: AbortSignal.timeout(10_000),
    });
    // Discord answers 204 No Content on success.
    if (!res.ok) throw new Error(`Discord webhook failed: HTTP ${res.status} ${await res.text()}`);
    trace("M5", "discord.ts › POST webhook", `message delivered to Discord (HTTP ${res.status})`, n.headline);
    return { delivered: "discord" };
  };
}
