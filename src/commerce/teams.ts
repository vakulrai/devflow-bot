// Sends notifications to a Microsoft Teams channel or chat through a Workflows webhook.
//
// Microsoft retired the old "Incoming Webhook" connectors. The current way:
//   Teams → channel (or chat) → ••• More options → Workflows →
//   template "Send webhook alerts to a channel" (Post to a channel when a webhook
//   request is received) → choose team + channel → Save → copy the URL.
// Put it in .env as TEAMS_WEBHOOK_URL. Treat it like a password.
//
// Teams Workflows expect an "Adaptive Card": a small JSON layout format, not plain text.

import { trace } from "../rag/debug.js";
import type { Notification, Notifier } from "./google-chat.js";

export function buildTeamsCard(n: Notification) {
  const icon = n.kind === "purchase" ? "🛒" : "👀";
  const label = n.kind === "purchase" ? "Purchase" : "Interest";
  return {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        contentUrl: null,
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.4",
          body: [
            {
              type: "TextBlock",
              text: `${icon} ${label}${n.urgency === "high" ? "  ·  🔥 High priority" : ""}`,
              size: "Small",
              weight: "Bolder",
              color: n.urgency === "high" ? "Attention" : "Accent",
            },
            { type: "TextBlock", text: n.headline, size: "Medium", weight: "Bolder", wrap: true },
            { type: "TextBlock", text: n.details, wrap: true, spacing: "Small" },
            { type: "TextBlock", text: `👉 **Suggested:** ${n.suggestedAction}`, wrap: true, spacing: "Medium" },
            { type: "TextBlock", text: `Customer #${n.customerId}`, size: "Small", isSubtle: true, spacing: "Small" },
          ],
        },
      },
    ],
  };
}

export function createTeamsNotifier(webhookUrl: string, fetchImpl: typeof fetch = fetch): Notifier {
  return async (n) => {
    const card = buildTeamsCard(n);
    const res = await fetchImpl(webhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(card),
      signal: AbortSignal.timeout(10_000),
    });
    // Workflows usually answer 202 Accepted: the flow then posts the card a moment later.
    if (!res.ok) throw new Error(`Teams webhook failed: HTTP ${res.status} ${await res.text()}`);
    trace("M5", "teams.ts › POST workflow webhook", `card accepted by Teams (HTTP ${res.status})`, n.headline);
    return { delivered: "teams" };
  };
}
