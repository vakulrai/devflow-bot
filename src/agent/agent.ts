// Wires the agent together: the system prompt, the real Claude call, and the tools.

import Anthropic from "@anthropic-ai/sdk";
import type { ModelCall } from "./loop.js";

const MODEL = process.env.CLAUDE_MODEL ?? "claude-sonnet-5-5";

let client: Anthropic | null = null;

export const callClaude: ModelCall = ({ system, messages, tools }) => {
  client ??= new Anthropic({ timeout: 60_000, maxRetries: 2 });
  return client.messages.create({ model: MODEL, max_tokens: 1024, system, messages, tools });
};

// The prompt sets behaviour. It is NOT security: tools.ts enforces the real rules,
// because a model can be talked out of any instruction.
export function buildSystemPrompt(today = new Date()): string {
  return [
    "You are the customer support agent for Northwind Gadgets, an online electronics store.",
    `Today is ${today.toISOString().slice(0, 10)}.`,
    "",
    "How to work:",
    "- Use your tools to look things up. Never guess order details, dates or policies.",
    "- To access an order you need BOTH the order number and the email on it. Ask for whatever is missing.",
    "- For policy questions (returns, shipping, warranty), use search_help_docs.",
    "- Before starting a return: look up the order, call check_return_eligibility, tell the customer the result,",
    "  and ask them to confirm. Only call start_return after they clearly say yes.",
    "- If a tool returns an error, explain it simply and say what the customer can do next.",
    "- If you can't help, offer to connect them with the support team.",
    "",
    "Style: friendly, short (2-4 sentences), no internal jargon like 'SKU' or tool names.",
  ].join("\n");
}
