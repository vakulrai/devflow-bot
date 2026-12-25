// Step 2 of RAG: turn text into vectors ("embeddings") so we can search by meaning,
// not keywords. "How do I send something back?" lands near "Returns policy".
//
// This runs a small open model (all-MiniLM-L6-v2, ~25 MB) locally: free, no API key.
// It downloads once on first use. In client work you might swap this for a hosted
// embeddings API (Voyage AI, OpenAI) — only this file changes.

import { pipeline } from "@huggingface/transformers";

export type EmbedFn = (texts: string[]) => Promise<number[][]>;

const MODEL = "Xenova/all-MiniLM-L6-v2";

type Extractor = (
  texts: string[],
  options: { pooling: "mean"; normalize: boolean },
) => Promise<{ tolist(): number[][] }>;

// Load the model once per process and reuse it (remember Lesson 1: the process stays alive).
let extractor: Promise<Extractor> | null = null;

export const embed: EmbedFn = async (texts) => {
  extractor ??= pipeline("feature-extraction", MODEL) as unknown as Promise<Extractor>;
  const model = await extractor;
  // normalize: true makes every vector length 1, so similarity = a simple dot product.
  const output = await model(texts, { pooling: "mean", normalize: true });
  return output.tolist();
};
