import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { loadConfig, mergeConfig } from "../dist/application/project-config.js";
import { project } from "./helpers/cli.mjs";

/** 建一个临时项目；给了内容就写成它的 `.knit/config.json`。 */
function projectWithConfig(t, content) {
  const dir = project(t);
  if (content !== undefined) writeFileSync(join(dir, ".knit", "config.json"), content);
  return dir;
}

test("没有配置文件时用缺省值", (t) => {
  const defaults = { config: { handoff: { fileBytes: 16384, totalBytes: 65536 } }, problems: [] };
  assert.deepEqual(loadConfig(projectWithConfig(t)), defaults);
  assert.deepEqual(loadConfig(projectWithConfig(t, "{}")), defaults);
});

test("升级按现行 schema 逐个修复字段，保留合法的空值、零值和命令数组", () => {
  const defaults = JSON.parse(readFileSync(new URL("../assets/templates/config.json", import.meta.url)));
  for (const root of [null, 3, "旧配置", []]) {
    assert.deepEqual(mergeConfig(root, defaults), { value: defaults, details: ["替换 $（使用模板缺省）"] });
  }
  const old = {
    handoff: null, runtime: { retainDays: 0, days: 7 }, run: { mode: "rex" },
    worktree: { setup: ["keep", "  "], setupTimeoutSeconds: null, autoMerge: true },
  };
  const merged = mergeConfig(old, defaults);
  assert.deepEqual(merged.value, {
    ...defaults, runtime: { retainDays: 0 }, worktree: { enabled: true, setup: [], setupTimeoutSeconds: null, autoMerge: true },
  });
  assert.deepEqual(merged.details.sort(), ["新增 worktree.enabled", "替换 handoff（使用模板缺省）", "清理 runtime.days",
    "替换 run.mode（使用模板缺省）", "替换 worktree.setup（使用模板缺省）"].sort());
  const valid = { ...defaults, runtime: { retainDays: null }, worktree: { enabled: false, setup: ["npm ci", "  npm run prepare  "], autoMerge: false } };
  assert.deepEqual(mergeConfig(valid, defaults), {
    value: { ...valid, worktree: { ...valid.worktree, setupTimeoutSeconds: null } }, details: ["新增 worktree.setupTimeoutSeconds"],
  });
});

test("写了的值生效", (t) => {
  assert.deepEqual(loadConfig(projectWithConfig(t, '{ "handoff": { "fileBytes": 100 } }')), {
    config: { handoff: { fileBytes: 100, totalBytes: 65536 } },
    problems: [],
  });
  assert.deepEqual(loadConfig(projectWithConfig(t, '{ "handoff": { "fileBytes": 100, "totalBytes": 200 } }')), {
    config: { handoff: { fileBytes: 100, totalBytes: 200 } },
    problems: [],
  });
});

test("run.mode 可以省略，也接受 auto 和 background", (t) => {
  for (const run of [{}, { mode: "auto" }, { mode: "background" }]) {
    const loaded = loadConfig(projectWithConfig(t, JSON.stringify({ run })));
    assert.deepEqual(loaded.problems, []);
    assert.deepEqual(loaded.config.run, run);
  }
});

test("run.mode 拒绝其他字符串和非字符串值，指出出错字段", (t) => {
  for (const mode of ["rex", "", 0, false, null, [], {}]) {
    const loaded = loadConfig(projectWithConfig(t, JSON.stringify({ run: { mode } })));
    assert.equal(loaded.config, null);
    assert.match(loaded.problems.join("\n"), /^\.knit\/config\.json：字段 run\/mode /);
  }
});

test("setupTimeoutSeconds 接受缺省、null 和正整数秒", (t) => {
  for (const value of [undefined, null, 2, 0, -1, 0.5, "3", false, {}]) {
    const loaded = loadConfig(projectWithConfig(t, JSON.stringify({ worktree: { setupTimeoutSeconds: value } })));
    if ([undefined, null, 2].includes(value)) {
      assert.deepEqual(loaded.problems, []);
      assert.equal(loaded.config.worktree.setupTimeoutSeconds, value);
    } else {
      assert.equal(loaded.config, null);
      assert.match(loaded.problems.join("\n"), /worktree\/setupTimeoutSeconds/);
    }
  }
});

test("Worktree 准备命令保留内容和顺序，空数组合法", (t) => {
  [[], ["npm ci", "  echo ready  "]].forEach((setup) => {
    assert.deepEqual(loadConfig(projectWithConfig(t, JSON.stringify({ worktree: { setup } }))), {
      config: { handoff: { fileBytes: 16384, totalBytes: 65536 }, worktree: { setup } },
      problems: [],
    });
  });
  assert.deepEqual(loadConfig(projectWithConfig(t, '{"worktree":{}}')), {
    config: { handoff: { fileBytes: 16384, totalBytes: 65536 }, worktree: {} },
    problems: [],
  });
});

[null, "npm ci", {}, [""], ["   "], ["echo ok", 1]].forEach((setup) => {
  test(`准备命令配置写错时指出配置文件和 setup：${JSON.stringify(setup)}`, (t) => {
    const loaded = loadConfig(projectWithConfig(t, JSON.stringify({ worktree: { setup } })));
    assert.equal(loaded.config, null);
    assert.match(loaded.problems.join("\n"), /^\.knit\/config\.json：.*worktree\/setup/);
  });
});

[null, [], "npm ci"].forEach((worktree) => {
  test(`worktree 必须是对象：${JSON.stringify(worktree)}`, (t) => {
    const loaded = loadConfig(projectWithConfig(t, JSON.stringify({ worktree })));
    assert.equal(loaded.config, null);
    assert.match(loaded.problems.join("\n"), /^\.knit\/config\.json：.*worktree/);
  });
});

test("worktree.enabled 接受布尔值，非布尔值指出出错字段", (t) => {
  [false, true].forEach((enabled) => {
    assert.deepEqual(loadConfig(projectWithConfig(t, JSON.stringify({ worktree: { enabled } }))), {
      config: { handoff: { fileBytes: 16384, totalBytes: 65536 }, worktree: { enabled } },
      problems: [],
    });
  });
  [null, 0, "false", [], {}].forEach((enabled) => {
    const loaded = loadConfig(projectWithConfig(t, JSON.stringify({ worktree: { enabled } })));
    assert.equal(loaded.config, null);
    assert.match(loaded.problems.join("\n"), /^\.knit\/config\.json：.*worktree\/enabled/);
  });
});

test("autoMerge 接受布尔值，未写时保持缺省关闭", (t) => {
  [false, true].forEach((autoMerge) => {
    assert.deepEqual(loadConfig(projectWithConfig(t, JSON.stringify({ worktree: { autoMerge } }))), {
      config: { handoff: { fileBytes: 16384, totalBytes: 65536 }, worktree: { autoMerge } },
      problems: [],
    });
  });
  [null, 0, "false", [], {}].forEach((autoMerge) => {
    const loaded = loadConfig(projectWithConfig(t, JSON.stringify({ worktree: { autoMerge } })));
    assert.equal(loaded.config, null);
    assert.match(loaded.problems.join("\n"), /^\.knit\/config\.json：.*worktree\/autoMerge/);
  });
});

test("运行目录保留天数接受非负整数或 null", (t) => {
  for (const retainDays of [null, 0, 3]) {
    assert.deepEqual(loadConfig(projectWithConfig(t, JSON.stringify({ runtime: { retainDays } }))).config.runtime, { retainDays });
  }
  for (const runtime of [{ retainDays: -1 }, { retainDays: 1.5 }, { retainDays: "14" }, { days: 2 }, null]) {
    const loaded = loadConfig(projectWithConfig(t, JSON.stringify({ runtime })));
    assert.equal(loaded.config, null);
    assert.match(loaded.problems.join("\n"), /^\.knit\/config\.json：.*runtime/);
  }
});

test("配置写错时指出问题", (t) => {
  const cases = [
    ["{ not json", "不是合法的 JSON"],
    ['{ "handof": {} }', "handof"],
    ['{ "handoff": { "fileBytes": 0 } }', "fileBytes"],
    ['{ "model": "p/m" }', "model"],
    ['{ "run": null }', "run"],
    ['{ "run": { "mdoe": "auto" } }', "run/mdoe"],
    ['{ "worktree": { "autoMerge": "true" } }', "autoMerge"],
    ['{ "worktree": { "setp": [] } }', "setp"],
  ];
  for (const [content, expected] of cases) {
    const loaded = loadConfig(projectWithConfig(t, content));
    assert.equal(loaded.config, null, content);
    assert.equal(loaded.problems.length, 1, JSON.stringify(loaded.problems));
    assert.ok(loaded.problems[0].startsWith(".knit/config.json："), loaded.problems[0]);
    assert.ok(loaded.problems[0].includes(expected), loaded.problems[0]);
  }
});
