// Step 4 of RAG: retrieve the best chunks, then ask the LLM to answer ONLY from them.
//
// Dependencies (embed, llm, store) are passed in, not imported. That's dependency
// injection, same idea as Symfony services. It lets tests swap in fakes, and lets
// you change LLM provider without touching this logic.

import { preview, trace, vectorPreview } from "./debug.js";
import type { EmbedFn } from "./embed.js";
import type { VectorStore } from "./store.js";

export type ChatMessage = { role: "user" | "assistant"; content: string };

export type LlmReply = { answer: string; cited: number[]; needs_human: boolean };
export type LlmFn = (system: string, messages: ChatMessage[]) => Promise<LlmReply>;

export type Answer = {
  answer: string;
  sources: { source: string; heading: string }[];
  needsHuman: boolean;
  topScore: number;
};

export const HANDOVER_MESSAGE =
  "I'm not sure about that one. Let me connect you with someone from our team who can help.";

export function createAnswerer(deps: {
  store: VectorStore;
  embed: EmbedFn;
  llm: LlmFn;
  topK?: number;
  minScore?: number; // below this, nothing relevant was found: don't even call the LLM
}) {
  const { store, embed, llm, topK = 4, minScore = 0.3 } = deps;

  return async function answer(question: string, history: ChatMessage[] = []): Promise<Answer> {
    const [queryVector] = await embed([question]);
    trace(7, "embed.ts › embed([question])", `"${question}" → vector`, vectorPreview(queryVector));

    const hits = store.search(queryVector, topK);
    const topScore = hits[0]?.score ?? 0;
    trace(
      8,
      "store.ts › search(vector, " + topK + ")",
      `compared with ${store.items.length} chunks, closest ${hits.length}:`,
      hits.map((h, i) => `[${i + 1}] ${h.score.toFixed(2)}  ${h.chunk.source} › ${h.chunk.heading}`).join("\n"),
    );

    // Guardrail 1: nothing relevant in the docs. Hand over instead of letting the model guess.
    // This also saves an LLM call (= money) on off-topic questions.
    if (topScore < minScore) {
      trace(9, "answer.ts › answer() minScore check", `${topScore.toFixed(2)} < ${minScore} → FAIL: hand over, Claude NOT called (steps 10-12 skipped)`);
      return { answer: HANDOVER_MESSAGE, sources: [], needsHuman: true, topScore };
    }

    trace(9, "answer.ts › answer() minScore check", `${topScore.toFixed(2)} >= ${minScore} → PASS: continue to Claude`);

    const context = hits
      .map((h, i) => `[${i + 1}] (${h.chunk.source}: ${h.chunk.heading})\n${h.chunk.text}`)
      .join("\n\n");

    // Guardrail 2: the prompt. Answer only from context, admit when you don't know.
    const system = [
      "You are a friendly support assistant for an online store.",
      "Answer ONLY using the numbered context passages below. Never invent policies, prices or dates.",
      "If the passages don't contain the answer, or the customer asks for a person, set needs_human to true and say you'll connect them with the team.",
      "Keep answers short: 2-4 sentences. List in `cited` the numbers of the passages you used.",
      "",
      "Context:",
      context,
    ].join("\n");

    // Keep only recent history: older turns cost tokens and rarely help.
    const messages: ChatMessage[] = [...history.slice(-6), { role: "user", content: question }];
    trace(10, "answer.ts › answer() builds prompt", `system prompt (${system.length} chars) + ${messages.length} message(s) → calling llm()`, system);

    const reply = await llm(system, messages);
    trace(11, "claude.ts › claudeLlm() returned", "Claude's structured reply:", reply);

    // Map the model's citation numbers back to real documents (ignoring any invalid numbers).
    const seen = new Set<string>();
    const sources = reply.cited
      .map((n) => hits[n - 1]?.chunk)
      .filter((c): c is NonNullable<typeof c> => Boolean(c))
      .filter((c) => !seen.has(c.id) && Boolean(seen.add(c.id)))
      .map((c) => ({ source: c.source, heading: c.heading }));

    const result = { answer: reply.answer, sources, needsHuman: reply.needs_human, topScore };
    trace(12, "answer.ts › answer() maps citations", `cited ${JSON.stringify(reply.cited)} → sources; returning to server.ts`, { ...result, answer: preview(result.answer), topScore: Number(topScore.toFixed(2)) });
    return result;
  };
}
