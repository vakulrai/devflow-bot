// Step 3 of RAG: store vectors and find the closest ones to a question.
// This is a "vector database" in ~30 lines, kept in a JSON file. Fine for a few thousand
// chunks. For bigger knowledge bases, the same idea runs in pgvector, Supabase,
// Pinecone or Qdrant. Learn it here first so those tools aren't magic.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Chunk } from "./chunk.js";

export const INDEX_PATH = "data/index.json";

export type IndexedChunk = Chunk & { vector: number[] };
export type Hit = { chunk: IndexedChunk; score: number };

export class VectorStore {
  constructor(public items: IndexedChunk[] = []) {}

  static async load(path: string): Promise<VectorStore> {
    const json = await readFile(path, "utf8");
    return new VectorStore(JSON.parse(json) as IndexedChunk[]);
  }

  async save(path: string): Promise<void> {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify(this.items));
  }

  // Cosine similarity. Vectors are normalized, so it's just the dot product:
  // 1.0 = same meaning, ~0 = unrelated.
  search(query: number[], topK = 4): Hit[] {
    return this.items
      .map((chunk) => ({ chunk, score: dot(query, chunk.vector) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, topK);
  }
}

function dot(a: number[], b: number[]): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}
