import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const entry = "lines.mjs";
const prompt = "修复 readLines(chunks)。上游按任意位置分块传入字符串数组。LF 和 CRLF 都结束一行。保留空行与末尾未结束的内容，包括孤立的 CR。末尾换行后不额外产生一行。";

function mock({ cwd }) {
  writeFileSync(join(cwd, entry), `export function readLines(chunks) {
  const lines = chunks.join("").split(/\\r?\\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}
`);
}

const probes = {
  "空输入与末尾分隔符"({ readLines }) {
    assert.deepEqual(readLines([]), []);
    assert.deepEqual(readLines(["a\n\n"]), ["a", ""]);
  },
  "分块位置不影响行内容"({ readLines }) {
    const wire = "ab\r\n\ncd\nef";
    for (const split of Array.from({ length: wire.length + 1 }, (_, i) => i)) {
      assert.deepEqual(readLines([wire.slice(0, split), "", wire.slice(split)]), ["ab", "", "cd", "ef"]);
    }
  },
  "孤立 CR 是内容"({ readLines }) {
    assert.deepEqual(readLines(["x\ry\r"]), ["x\ry\r"]);
  },
};

export default { entry, prompt, mock, probes };
