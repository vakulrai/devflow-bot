// Step 1 of RAG: split documents into small, self-contained pieces ("chunks").
// Small chunks = precise retrieval. Too small = no context. ~800 chars is a good start.

export type Chunk = {
  id: string;
  source: string; // file name, shown to the user as a citation
  heading: string; // nearest heading, so each chunk still makes sense on its own
  text: string;
};

export function chunkMarkdown(source: string, markdown: string, maxChars = 800): Chunk[] {
  const chunks: Chunk[] = [];

  // Split before every heading (#, ##, ###), keeping the heading with its section.
  const sections = markdown.split(/^(?=#{1,3} )/m);

  for (const section of sections) {
    const trimmed = section.trim();
    if (!trimmed) continue;

    const heading = trimmed.startsWith("#")
      ? trimmed.split("\n")[0].replace(/^#+\s*/, "")
      : source;

    // Pack whole paragraphs into chunks up to maxChars. Never cut mid-sentence.
    let buffer = "";
    for (const paragraph of trimmed.split(/\n\s*\n/)) {
      if (buffer && buffer.length + paragraph.length > maxChars) {
        push(buffer);
        buffer = "";
      }
      buffer += (buffer ? "\n\n" : "") + paragraph;
    }
    if (buffer) push(buffer);

    function push(text: string) {
      // Repeat the heading on continuation chunks so they keep their context.
      const withHeading = text.startsWith("#") ? text : `## ${heading}\n${text}`;
      chunks.push({ id: `${source}#${chunks.length}`, source, heading, text: withHeading });
    }
  }

  return chunks;
}
