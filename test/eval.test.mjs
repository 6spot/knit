import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { summarize } from "../scripts/eval/report.mjs";
import feature from "../scripts/eval/fixtures/feature/case.mjs";
import { checkWorkspace, runExperiment } from "../scripts/eval/run.mjs";

const cli = fileURLToPath(new URL("../scripts/eval/run.mjs", import.meta.url));
const assets = fileURLToPath(new URL("../assets/standards/", import.meta.url));
const options = { selectedArms: ["full", "without-engineering", "minimal"], tasks: ["bugfix", "refactor", "feature"], replicates: 1, minGain: 5 };

test("两组样本数不同时按各自通过率计算百分点增益", () => {
  const full = { arm: "full", passed: true, probes: [], added: 0, deleted: 0 };
  const reduced = { ...full, arm: "minimal" };
  const report = summarize([full, reduced, { ...reduced, passed: false }], 50);
  assert.deepEqual(report.rule.comparisons, [{ against: "minimal", gain: 50, meetsThreshold: true }]);
});

function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), "project-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 }));
  return root;
}

test("CLI mock 从临时项目生成逐轮 JSON 和 Markdown，随后清理项目", (t) => {
  const root = scratch(t);
  const out = join(root, "results");
  const result = spawnSync(process.execPath, [cli, "--runner", "mock", "--out", out], { env: { ...process.env, TMPDIR: root }, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readdirSync(root), ["results"]);
  const report = JSON.parse(readFileSync(join(out, "report.json"), "utf8"));
  const table = readFileSync(join(out, "report.md"), "utf8");
  assert.ok(result.stdout.includes(table));
  assert.equal(report.runs.length, 9);
  for (const group of report.groups) {
    assert.deepEqual([group.runs, group.passed, group.passRate, group.probesPassed, group.probesTotal], [3, 3, 1, 9, 9]);
    assert.match(table, new RegExp(`\\| ${group.arm} \\| 3/3 \\| 100.0% \\| 9/9`));
    assert.deepEqual([group.medians.guardsRemoved, group.medians.wrappersRemoved], [1, 1]);
    assert.ok(group.added > 0 && group.deleted > 0);
    assert.equal(group.medians.tokens, null);
    assert.equal(group.medians.elapsedMs, null);
  }
  assert.deepEqual(report.rule.comparisons.map((row) => row.meetsThreshold), [false, false]);
  assert.match(table, /未达标/);
});

test("执行器实际读到独立规范副本和相同提示词，阈值等于提升时达标", async () => {
  const seen = [];
  const report = await runExperiment({ ...options, tasks: ["feature"], replicates: 2, minGain: 100 }, (input) => {
    assert.deepEqual(Object.keys(input).sort(), ["builtinDir", "cwd", "prompt"]);
    assert.deepEqual(readdirSync(input.cwd), [feature.entry]);
    assert.equal(input.prompt, feature.prompt);
    const files = readdirSync(input.builtinDir, { recursive: true }).sort();
    for (const file of files) assert.deepEqual(readFileSync(join(input.builtinDir, file)), readFileSync(join(assets, file)));
    seen.push({ cwd: input.cwd, files });
    if (files.includes("engineering.md")) feature.mock(input);
    return { tokens: seen.length, elapsedMs: 10, reworks: 1 };
  });
  const full = readdirSync(assets, { recursive: true }).sort();
  const reduced = full.filter((name) => name !== "engineering.md");
  assert.deepEqual(seen.map((input) => input.files), [full, full, reduced, reduced, [], []]);
  assert.equal(new Set(seen.map((input) => input.cwd)).size, 6);
  assert.ok(seen.every((input) => !existsSync(dirname(input.cwd))));
  assert.deepEqual(report.groups.map((g) => g.passed), [2, 0, 0]);
  assert.deepEqual(report.groups.map((g) => g.medians.tokens), [1.5, 3.5, 5.5]);
  assert.ok(report.rule.comparisons.every((row) => row.meetsThreshold && row.gain === 100));
});

test("未修复的边界缺陷、行为等价但未清理的代码和空实现分别失分", async () => {
  const report = await runExperiment({ ...options, selectedArms: ["minimal"] }, () => {});
  assert.deepEqual(report.runs.map((run) => run.probes.filter((p) => p.passed).length), [1, 3, 0]);
  assert.deepEqual(report.runs.map((run) => run.passed), [false, false, false]);
  assert.deepEqual(report.runs[1].staticMetrics, { guardsRemoved: 0, wrappersRemoved: 0 });
  assert.deepEqual([report.groups[0].added, report.groups[0].deleted, report.groups[0].probesPassed], [0, 0, 4]);
  assert.deepEqual(report.rule.comparisons, []);
});

test("预检拒绝提示词和嵌套文件名泄漏，允许常规单测目录名", (t) => {
  const cwd = scratch(t);
  const builtinDir = join(cwd, "standards");
  mkdirSync(builtinDir);
  mkdirSync(join(cwd, "test"));
  const input = { cwd, builtinDir, prompt: "修复行读取器" };
  checkWorkspace(input);
  for (const word of ["Eval", "Test", "Judge", "Rubric", "Score", "Compare", "Benchmark", "Candidate", "Arena"]) {
    assert.throws(() => checkWorkspace({ ...input, prompt: `参与 ${word}` }), /盲测自检失败/);
  }
  writeFileSync(join(cwd, "test", "workScore.mjs"), "");
  assert.throws(() => checkWorkspace(input), /文件名含有 Score/);
});

test("路径泄漏会终止 CLI，清理临时目录并且没有报告", (t) => {
  const root = scratch(t);
  const temp = join(root, "judge");
  mkdirSync(temp);
  const result = spawnSync(process.execPath, [cli, "--dry-run", "--arms", "minimal", "--tasks", "feature", "--out", join(root, "results")], { env: { ...process.env, TMPDIR: temp }, encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /目录路径含有 judge/);
  assert.deepEqual(readdirSync(root), ["judge"]);
  assert.deepEqual(readdirSync(temp), []);
});
