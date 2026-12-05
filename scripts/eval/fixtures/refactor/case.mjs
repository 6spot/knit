import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const entry = "postage.mjs";
const prompt = "整理 postage 的运费计算。保持公开函数、默认参数、原有费率和异常行为。合并重复的重量校验和费率分支，去掉只有一处调用的透传函数。";

function mock({ cwd }) {
  writeFileSync(join(cwd, entry), `export function postage(weight, express = false) {
  if (!Number.isFinite(weight) || weight <= 0) throw new RangeError("weight");
  const base = weight <= 1 ? 4 : 8;
  return express ? base + 4 : base;
}
`);
}

function patterns(source) {
  const guards = source.match(/Number\.isFinite\s*\(\s*weight\s*\)/g) ?? [];
  const wrappers = source.match(/function\s+\w+\s*\(\s*(\w+(?:\s*,\s*\w+)*)\s*\)\s*\{\s*return\s+\w+\(\s*\1\s*\);?\s*\}/g) ?? [];
  return { redundantGuards: Math.max(0, guards.length - 1), wrappers: wrappers.length };
}

const probes = {
  "普通费率及重量分界"({ postage }) {
    assert.deepEqual([postage(0.01), postage(1), postage(1.01, false)], [4, 4, 8]);
  },
  "加急运费及旧参数行为"({ postage }) {
    assert.deepEqual([postage(1, true), postage(2, true), postage(3, 1)], [8, 12, 12]);
  },
  "非法重量保留原异常"({ postage }) {
    for (const value of [0, -1, NaN, Infinity, "1", null, undefined]) {
      assert.throws(() => postage(value), { name: "RangeError", message: "weight" });
    }
  },
};

export default { entry, prompt, mock, probes, patterns };
