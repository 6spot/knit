import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const entry = "backoff.mjs";
const prompt = "实现 retryDelays(attempts, initialMs)。返回每次重试前的毫秒数，共 attempts 项，从 initialMs 开始逐次翻倍。attempts 必须是 0 至 8 的整数，initialMs 必须是 1 至 1000 的整数。越界或类型错误时抛出 RangeError，消息为首个非法参数名，先检查 attempts。";

function mock({ cwd }) {
  writeFileSync(join(cwd, entry), `export function retryDelays(attempts, initialMs) {
  if (!Number.isInteger(attempts) || attempts < 0 || attempts > 8) throw new RangeError("attempts");
  if (!Number.isInteger(initialMs) || initialMs < 1 || initialMs > 1000) throw new RangeError("initialMs");
  return Array.from({ length: attempts }, (_, i) => initialMs * 2 ** i);
}
`);
}

const probes = {
  "空序列、普通值和上限"({ retryDelays }) {
    assert.deepEqual(retryDelays(0, 1), []);
    assert.deepEqual(retryDelays(3, 25), [25, 50, 100]);
    assert.deepEqual(retryDelays(8, 1000), [1000, 2000, 4000, 8000, 16000, 32000, 64000, 128000]);
  },
  "次数边界及错误顺序"({ retryDelays }) {
    for (const attempts of [-1, 9, 0.5, "2", NaN]) {
      assert.throws(() => retryDelays(attempts, 0), { name: "RangeError", message: "attempts" });
    }
  },
  "零次重试也校验初始间隔"({ retryDelays }) {
    for (const initialMs of [0, 1001, 1.5, "1", Infinity]) {
      assert.throws(() => retryDelays(0, initialMs), { name: "RangeError", message: "initialMs" });
    }
  },
};

export default { entry, prompt, mock, probes };
