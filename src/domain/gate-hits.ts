const marker = /\b(?:pytest\.mark\.skip|(?:test|describe|it)\.skip)\b|\.skip\s*\(|\b(?:xit|xdescribe|t\.Skip)\s*\(|@(?:Disabled|Ignore|ts-ignore|ts-expect-error|ts-nocheck)\b|#\[ignore\]|\b(?:eslint-disable|biome-ignore|nolint)\b|#\s*(?:noqa\b|type:\s*ignore\b)/g;

export interface GateHit {
  path: string;
  line: number;
  marker: string;
}

export function* addedLineHits(path: string, line: number, content: string): Generator<GateHit> {
  for (const match of content.matchAll(marker)) yield { path, line, marker: match[0] };
}

/** Git 用 C 风格引号表示路径中的控制字符；空格路径末尾可带制表符。 */
function destination(header: string) {
  const name = header.slice(4).split("\t", 1)[0]!;
  const escapes: Record<string, string> = { a: "\x07", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" };
  const path = name.startsWith('"') ? name.slice(1, -1).replace(/\\([0-7]{3}|.)/g,
    (_, code: string) => code.length === 3 ? String.fromCharCode(parseInt(code, 8)) : escapes[code] ?? code) : name;
  return path.replace(/^b\//, "");
}

export function* scanUnifiedDiff(diff: string | Iterable<string>): Generator<GateHit> {
  const lines = typeof diff === "string" ? diff.split(/\r?\n/) : diff;
  let path = "";
  let line = 0;
  let remaining = 0;
  for (const text of lines) {
    if (text.startsWith("diff --git ")) { path = ""; remaining = 0; }
    if (!remaining && text.startsWith("+++ ")) {
      path = destination(text);
      continue;
    }
    if (text.startsWith("@@ ")) {
      const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(text);
      line = Number(hunk?.[1]);
      remaining = Number(hunk?.[2] ?? (hunk ? 1 : 0));
      continue;
    }
    if (!remaining || !(text.startsWith("+") || text.startsWith(" "))) continue;
    if (text.startsWith("+") && path && !/\.md$/i.test(path)) yield* addedLineHits(path, line, text.slice(1));
    line++;
    remaining--;
  }
}
