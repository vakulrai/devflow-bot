// Step-by-step trace logging for learning.
// RAG steps are numbered 1-13 (the walkthrough). Agent steps are A1-A5.
// Turn on with DEBUG_RAG=1 in .env, turn off by removing it (or setting it to 0).

export function trace(step: number | string, where: string, what: string, data?: unknown): void {
  if (process.env.DEBUG_RAG !== "1") return;
  console.log(`\n\x1b[36m[step ${step}]\x1b[0m \x1b[35m${where}\x1b[0m\n  ${what}`);
  if (data !== undefined) console.log(indent(format(data)));
}

// Short one-line preview of a long text.
export function preview(text: string, max = 90): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length > max ? oneLine.slice(0, max) + "…" : oneLine;
}

// "[0.021, -0.113, 0.087, 0.004, …] (384 numbers)" instead of printing all 384.
export function vectorPreview(vector: number[]): string {
  const head = vector.slice(0, 4).map((n) => n.toFixed(3)).join(", ");
  return `[${head}, …] (${vector.length} numbers)`;
}

function format(data: unknown): string {
  if (typeof data === "string") return data;
  // Shorten any long list of numbers (vectors) so the log stays readable.
  return JSON.stringify(
    data,
    (_key, value) =>
      Array.isArray(value) && value.length > 8 && value.every((v) => typeof v === "number")
        ? vectorPreview(value)
        : value,
    2,
  );
}

function indent(text: string): string {
  return text
    .split("\n")
    .map((line) => "    " + line)
    .join("\n");
}
