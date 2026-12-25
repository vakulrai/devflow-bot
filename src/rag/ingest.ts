// Build the search index: docs/*.md -> chunks -> embeddings -> data/index.json
// Run with: npm run ingest   (re-run whenever the docs change)

import "dotenv/config";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chunkMarkdown, type Chunk } from "./chunk.js";
import { preview, trace, vectorPreview } from "./debug.js";
import { embed } from "./embed.js";
import { INDEX_PATH, VectorStore, type IndexedChunk } from "./store.js";

const DOCS_DIR = "docs";

async function main() {
  const files = (await readdir(DOCS_DIR)).filter((f) => f.endsWith(".md"));
  if (files.length === 0) throw new Error(`No .md files in ${DOCS_DIR}/`);

  const chunks: Chunk[] = [];
  for (const file of files) {
    const markdown = await readFile(join(DOCS_DIR, file), "utf8");
    trace(1, "ingest.ts › main()", `read ${DOCS_DIR}/${file} (${markdown.length} characters)`, preview(markdown));

    const fileChunks = chunkMarkdown(file, markdown);
    trace(
      2,
      "chunk.ts › chunkMarkdown()",
      `${file} → ${fileChunks.length} chunks`,
      fileChunks.map((c) => ({ id: c.id, heading: c.heading, text: preview(c.text, 60) })),
    );
    chunks.push(...fileChunks);
  }
  console.log(`Split ${files.length} files into ${chunks.length} chunks. Embedding...`);

  // Embed in small batches: keeps memory flat, and with a paid API it respects rate limits.
  const indexed: IndexedChunk[] = [];
  const BATCH = 16;
  for (let i = 0; i < chunks.length; i += BATCH) {
    const batch = chunks.slice(i, i + BATCH);
    const vectors = await embed(batch.map((c) => c.text));
    trace(
      3,
      "embed.ts › embed()",
      `${batch.length} texts → ${vectors.length} vectors`,
      batch.slice(0, 3).map((c, j) => ({ id: c.id, vector: vectorPreview(vectors[j]) })),
    );
    batch.forEach((chunk, j) => indexed.push({ ...chunk, vector: vectors[j] }));
  }

  await new VectorStore(indexed).save(INDEX_PATH);
  trace(4, "store.ts › VectorStore.save()", `wrote ${indexed.length} chunks + vectors to ${INDEX_PATH}`);
  console.log(`Saved ${indexed.length} chunks to ${INDEX_PATH}`);
}

// Only run when executed directly (npm run ingest), not when imported.
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
