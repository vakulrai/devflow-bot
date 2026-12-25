// Tests for the RAG logic, with fake embeddings and a fake LLM:
// fast, free, no network, no API key. Run with: npm test

import assert from "node:assert/strict";
import { test } from "node:test";
import { createAnswerer, HANDOVER_MESSAGE, type LlmFn } from "./answer.js";
import { chunkMarkdown } from "./chunk.js";
import { VectorStore } from "./store.js";

// Fake embedder: a bag-of-words vector. Crude, but similar texts still score higher.
const VOCAB = ["return", "refund", "days", "shipping", "delivery", "free", "warranty", "year", "pizza"];
async function fakeEmbed(texts: string[]) {
  return texts.map((text) => {
    const lower = text.toLowerCase();
    const v = VOCAB.map((word) => (lower.includes(word) ? 1 : 0));
    const length = Math.hypot(...v) || 1;
    return v.map((x) => x / length);
  });
}

async function buildStore() {
  const chunks = [
    ...chunkMarkdown("returns.md", "# Returns\n\nReturn items within 30 days for a refund."),
    ...chunkMarkdown("shipping.md", "# Shipping\n\nStandard delivery is free over $50."),
  ];
  const vectors = await fakeEmbed(chunks.map((c) => c.text));
  return new VectorStore(chunks.map((c, i) => ({ ...c, vector: vectors[i] })));
}

test("chunkMarkdown keeps headings with their text", () => {
  const chunks = chunkMarkdown("a.md", "# A\n\nfirst\n\n## B\n\nsecond");
  assert.equal(chunks.length, 2);
  assert.equal(chunks[1].heading, "B");
  assert.match(chunks[1].text, /second/);
});

test("answers from the most relevant chunk and maps citations to sources", async () => {
  let seenSystemPrompt = "";
  const fakeLlm: LlmFn = async (system) => {
    seenSystemPrompt = system;
    return { answer: "You have 30 days.", cited: [1, 99], needs_human: false };
  };
  const answer = createAnswerer({ store: await buildStore(), embed: fakeEmbed, llm: fakeLlm });

  const result = await answer("How many days do I have to return for a refund?");

  assert.equal(result.answer, "You have 30 days.");
  assert.match(seenSystemPrompt, /\[1\] \(returns\.md/); // best match is passage [1]
  assert.deepEqual(result.sources, [{ source: "returns.md", heading: "Returns" }]); // 99 ignored
  assert.equal(result.needsHuman, false);
});

test("hands over without calling the LLM when nothing relevant is found", async () => {
  let llmCalled = false;
  const fakeLlm: LlmFn = async () => {
    llmCalled = true;
    return { answer: "", cited: [], needs_human: false };
  };
  const answer = createAnswerer({ store: await buildStore(), embed: fakeEmbed, llm: fakeLlm });

  const result = await answer("Do you sell pizza?");

  assert.equal(llmCalled, false);
  assert.equal(result.answer, HANDOVER_MESSAGE);
  assert.equal(result.needsHuman, true);
});
