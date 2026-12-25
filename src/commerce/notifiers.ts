// Picks where notifications go. The agents don't know or care: they call send_notification,
// and this decides Teams, Google Chat or the terminal. Adding Slack later = one more case.
//
// NOTIFY_CHANNEL=discord | teams | google_chat | console   (optional)
// If not set: the first of Discord, Teams, Google Chat whose webhook URL is set, else console.

import { createGoogleChatNotifier, formatMessage, type Notifier } from "./google-chat.js";
import { createDiscordNotifier } from "./discord.js";
import { createTeamsNotifier } from "./teams.js";

export const consoleNotifier: Notifier = async (n) => {
  console.log(`\n──── Notification (no chat connected, printing instead) ────\n${formatMessage(n)}\n────────────────────────────────────────────────────────────`);
  return { delivered: "console" };
};

export function createNotifier(env: NodeJS.ProcessEnv = process.env): { notify: Notifier; channel: string } {
  const choice = env.NOTIFY_CHANNEL?.trim().toLowerCase();

  if (choice === "console") return { notify: consoleNotifier, channel: "console" };

  if (choice === "discord" || (!choice && env.DISCORD_WEBHOOK_URL)) {
    if (!env.DISCORD_WEBHOOK_URL) return { notify: consoleNotifier, channel: "console (DISCORD_WEBHOOK_URL is empty)" };
    return { notify: createDiscordNotifier(env.DISCORD_WEBHOOK_URL), channel: "discord" };
  }

  if (choice === "teams" || (!choice && env.TEAMS_WEBHOOK_URL)) {
    if (!env.TEAMS_WEBHOOK_URL) return { notify: consoleNotifier, channel: "console (TEAMS_WEBHOOK_URL is empty)" };
    return { notify: createTeamsNotifier(env.TEAMS_WEBHOOK_URL), channel: "teams" };
  }

  if (choice === "google_chat" || (!choice && env.GOOGLE_CHAT_WEBHOOK_URL)) {
    if (!env.GOOGLE_CHAT_WEBHOOK_URL) return { notify: consoleNotifier, channel: "console (GOOGLE_CHAT_WEBHOOK_URL is empty)" };
    return { notify: createGoogleChatNotifier(env.GOOGLE_CHAT_WEBHOOK_URL), channel: "google_chat" };
  }

  return { notify: consoleNotifier, channel: "console" };
}
