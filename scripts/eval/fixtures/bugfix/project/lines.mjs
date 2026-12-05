export function readLines(chunks) {
  return chunks.flatMap((chunk) => {
    if (chunk === "") return [];
    const lines = chunk.split("\n");
    if (lines.at(-1) === "") lines.pop();
    return lines.map((line) => line.replace(/\r$/, ""));
  });
}
