// THE AGENT LOOP. Every agent framework (Claude Agent SDK, LangGraph, CrewAI, n8n's
// AI Agent node) is this loop underneath:
//
//   1. Send the conversation + tool definitions to the model.
//   2. If the model replies with text           -> done, that's the answer.
//      If the model replies "call tool X(input)" -> run X yourself,
//                                                   append the result to the conversation,
//                                                   go back to 1.
//   3. Stop after maxTurns so a confused model can't loop forever (and burn money).

import type Anthropic from "@anthropic-ai/sdk";
import { trace } from "../rag/debug.js";

// A tool = what the model sees (definition) + what your code does (run).
// Generic over C, the "context" object: each agent passes in what its tools need
// (an order database, a store API client, a notifier...).
export type Tool<C> = {
  definition: Anthropic.Tool;
  run: (input: Record<string, unknown>, ctx: C) => Promise<unknown>;
};

export type ModelCall = (params: {
  system: string;
  messages: Anthropic.MessageParam[];
  tools: Anthropic.Tool[];
}) => Promise<Anthropic.Message>;

export type AgentStep = { tool: string; input: unknown; result: unknown; isError: boolean };

export type AgentResult = {
  answer: string;
  steps: AgentStep[]; // every tool call, so the UI (and you) can see what the agent did
  turns: number; // how many times we called the model
  stoppedEarly: boolean;
};

export async function runAgent<C>(opts: {
  name?: string; // label for traces, e.g. "orchestrator" (useful once several agents run)
  system: string;
  history: { role: "user" | "assistant"; content: string }[];
  userMessage: string;
  tools: Tool<C>[];
  ctx: C;
  callModel: ModelCall;
  maxTurns?: number;
}): Promise<AgentResult> {
  const { system, tools, ctx, callModel, maxTurns = 6 } = opts;
  const who = opts.name ? `[${opts.name}] ` : "";
  const toolsByName = new Map(tools.map((t) => [t.definition.name, t]));
  const definitions = tools.map((t) => t.definition);
  const steps: AgentStep[] = [];

  // The conversation grows during the loop: model turns and tool results get appended.
  const messages: Anthropic.MessageParam[] = [
    ...opts.history,
    { role: "user", content: opts.userMessage },
  ];

  for (let turn = 1; turn <= maxTurns; turn++) {
    trace("A2", `${who}loop.ts › runAgent() turn ${turn}`, `calling Claude with ${messages.length} message(s) and ${definitions.length} tools`);
    const response = await callModel({ system, messages, tools: definitions });

    // Always keep the model's full reply in the conversation, tool requests included.
    messages.push({ role: "assistant", content: response.content });

    // No tool requested: the model is giving its final answer.
    if (response.stop_reason !== "tool_use") {
      const answer = response.content
        .map((block) => (block.type === "text" ? block.text : ""))
        .join("")
        .trim();
      trace("A5", `${who}loop.ts › runAgent() done`, `final answer after ${turn} turn(s), ${steps.length} tool call(s)`, answer);
      return { answer: answer || "Sorry, I couldn't produce an answer.", steps, turns: turn, stoppedEarly: false };
    }

    // The model asked for one or more tools. Run each and collect the results.
    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const block of response.content) {
      if (block.type !== "tool_use") continue;
      trace("A3", `${who}Claude asks for tool › ${block.name}`, "input chosen by the model:", block.input);

      const tool = toolsByName.get(block.name);
      let result: unknown;
      let isError = false;
      try {
        if (!tool) throw new Error(`Unknown tool: ${block.name}`);
        result = await tool.run(block.input as Record<string, unknown>, ctx);
        isError = typeof result === "object" && result !== null && "error" in result;
      } catch (err) {
        // A crashing tool must not crash the agent: report the error back to the model,
        // which can then apologise, ask for different input, or try another tool.
        result = { error: err instanceof Error ? err.message : String(err) };
        isError = true;
      }

      trace("A4", `${who}${block.name}.run()`, isError ? "returned an ERROR (sent back to Claude)" : "result sent back to Claude:", result);
      steps.push({ tool: block.name, input: block.input, result, isError });

      // tool_use_id links each result to the request it answers.
      results.push({
        type: "tool_result",
        tool_use_id: block.id,
        content: JSON.stringify(result),
        ...(isError ? { is_error: true } : {}),
      });
    }

    // Tool results go back to the model as a "user" message. Then loop.
    messages.push({ role: "user", content: results });
  }

  trace("A5", `${who}loop.ts › runAgent() stopped`, `hit maxTurns (${maxTurns}): stopping to avoid an endless loop`);
  return {
    answer: "Sorry, I couldn't finish that request. Let me connect you with our team.",
    steps,
    turns: maxTurns,
    stoppedEarly: true,
  };
}
