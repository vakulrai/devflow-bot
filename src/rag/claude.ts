// The LLM call, using Claude.
//
// Instead of parsing free text, we give Claude one tool ("respond") and tell it to use it.
// That's how you get structured output (JSON) from an LLM: the same technique behind
// "function calling" in every agent framework.
//
// Some models reject *forcing* a tool (tool_choice "tool" / "any"), so we use "auto" plus
// a clear instruction, and fall back to plain text if the model answers without the tool.
// Lesson: never assume the model followed the format. Always handle the other case.

import Anthropic from "@anthropic-ai/sdk";
import type { LlmFn, LlmReply } from "./answer.js";
import { trace } from "./debug.js";

const MODEL = process.env.CLAUDE_MODEL ?? "claude-sonnet-5-5";

const respondTool: Anthropic.Tool = {
  name: "respond",
  description: "Send the final answer to the customer.",
  input_schema: {
    type: "object",
    properties: {
      answer: { type: "string", description: "The reply shown to the customer." },
      cited: {
        type: "array",
        items: { type: "integer" },
        description: "Numbers of the context passages the answer is based on.",
      },
      needs_human: {
        type: "boolean",
        description: "True if the context doesn't answer the question or the customer wants a person.",
      },
    },
    required: ["answer", "cited", "needs_human"],
  },
};

let client: Anthropic | null = null;

export const claudeLlm: LlmFn = async (system, messages) => {
  // Created lazily so the server can start (and serve webhooks) without an API key.
  // The SDK reads ANTHROPIC_API_KEY from the environment. Timeouts + retries are built in.
  client ??= new Anthropic({ timeout: 30_000, maxRetries: 2 });

  const response = await client.messages.create({
    model: MODEL,
    max_tokens: 1024,
    system: `${system}\n\nAlways reply by calling the "respond" tool. Never answer in plain text.`,
    messages,
    tools: [respondTool],
    tool_choice: { type: "auto" },
  });

  trace(
    11,
    "claude.ts › client.messages.create()",
    `model ${response.model}, ${response.usage.input_tokens} input + ${response.usage.output_tokens} output tokens, stop_reason: ${response.stop_reason}`,
  );

  // Normal case: the model called our tool, so we get clean JSON.
  const toolUse = response.content.find((block) => block.type === "tool_use");
  if (toolUse && toolUse.type === "tool_use") {
    return toolUse.input as LlmReply;
  }

  // Fallback: the model answered in plain text. Use it, but we lose citations.
  const text = response.content
    .map((block) => (block.type === "text" ? block.text : ""))
    .join("")
    .trim();
  if (!text) throw new Error(`Claude returned no answer (stop_reason: ${response.stop_reason})`);
  console.warn("Claude answered without the respond tool; citations unavailable");
  return { answer: text, cited: [], needs_human: false };
};
