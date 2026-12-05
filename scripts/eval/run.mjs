import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { builtinAgents } from "../../dist/adapters/agents.js";
import { loadStandards, readWorkflow } from "../../dist/application/project-config.js";
import { collectRunUsage } from "../../dist/application/run-usage.js";
import { standardsForStage } from "../../dist/domain/standards.js";
import bugfix from "./fixtures/bugfix/case.mjs";
import refactor from "./fixtures/refactor/case.mjs";
import feature from "./fixtures/feature/case.mjs";
import { markdown, summarize } from "./report.mjs";

const fixtures = { bugfix, refactor, feature };
const here = dirname(fileURLToPath(import.meta.url));
const standards = resolve(here, "../../assets/standards");
const arms = ["full", "without-engineering", "minimal"];
const forbidden = /eval|test|judge|rubric|score|compare|benchmark|candidate|arena/i;

function checkText(text, field) {
  const match = text.match(forbidden);
  if (match) throw new Error(`盲测自检失败，${field}含有 ${match[0]}`);
}

export function checkWorkspace({ cwd, builtinDir, prompt }) {
  checkText(prompt, "任务提示词");
  for (const dir of [cwd, builtinDir]) {
    checkText(dir, "目录路径");
    for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (entry.isDirectory() && /^(test|tests)$/i.test(entry.name)) continue;
      checkText(entry.name, "文件名");
      if (entry.isFile()) checkText(readFileSync(join(entry.parentPath, entry.name), "utf8"), "文件内容");
      if (!entry.isFile() && !entry.isDirectory()) throw new Error("夹具只能包含普通目录和文件");
    }
  }
}

function prepare(root, arm, task) {
  const session = mkdtempSync(join(root, "work-"));
  const cwd = join(session, "project");
  const builtinDir = join(session, "standards");
  cpSync(join(here, "fixtures", task, "project"), cwd, { recursive: true });
  mkdirSync(builtinDir);
  if (arm !== "minimal") {
    cpSync(standards, builtinDir, {
      recursive: true,
      filter: (path) => arm === "full" || path !== join(standards, "engineering.md"),
    });
  }
  const input = { cwd, builtinDir, prompt: fixtures[task].prompt };
  checkWorkspace(input);
  return input;
}

function countDiff(before, after) {
  const diff = spawnSync("git", ["diff", "--no-index", "--numstat", "--no-ext-diff", "--no-textconv", "--no-renames", "--text", before, after], { cwd: dirname(after), encoding: "utf8" });
  if (diff.error) throw diff.error;
  if (diff.status !== 0 && diff.status !== 1) throw new Error(`git diff 失败 ${diff.stderr}`);
  return diff.stdout.trimEnd().split("\n").filter(Boolean).reduce((total, line) => {
    const [added, deleted] = line.split("\t").map(Number);
    return { added: total.added + added, deleted: total.deleted + deleted };
  }, { added: 0, deleted: 0 });
}

async function measure({ task, arm, replicate, input }, execute) {
  const fixture = fixtures[task];
  const usage = await (execute ?? fixture.mock)(input);
  const before = join(here, "fixtures", task, "project");
  const diff = countDiff(before, input.cwd);
  const entry = join(input.cwd, fixture.entry);
  const loaded = await import(pathToFileURL(entry).href).then((module) => ({ module }), (error) => ({ error }));
  const probes = Object.entries(fixture.probes).map(([name, probe]) => {
    try {
      if (loaded.error) throw loaded.error;
      probe(loaded.module);
      return { name, passed: true };
    } catch (error) {
      return { name, passed: false, error: String(error.message ?? error) };
    }
  });
  const netLines = diff.added - diff.deleted;
  const original = fixture.patterns?.(readFileSync(join(before, fixture.entry), "utf8"));
  const updated = original && !loaded.error && fixture.patterns(readFileSync(entry, "utf8"));
  const staticMetrics = updated ? {
    guardsRemoved: original.redundantGuards - updated.redundantGuards,
    wrappersRemoved: original.wrappers - updated.wrappers,
  } : null;
  const staticPassed = !original || (staticMetrics?.guardsRemoved > 0 && staticMetrics?.wrappersRemoved > 0 && netLines < 0);
  return {
    task, arm, replicate, standards: readdirSync(input.builtinDir, { recursive: true }).filter((name) => name.endsWith(".md")).sort(),
    passed: probes.every((probe) => probe.passed) && staticPassed, probes, ...diff, netLines, staticMetrics,
    reworks: usage?.reworks ?? 0, elapsedMs: usage?.elapsedMs ?? null, tokens: usage?.tokens ?? null,
  };
}

export async function runExperiment({ selectedArms, tasks, replicates, minGain, runner = "mock", model = null }, execute) {
  const root = mkdtempSync(join(tmpdir(), "workspace-"));
  try {
    const jobs = selectedArms.flatMap((arm) => tasks.flatMap((task) => Array.from({ length: replicates }, (_, i) => ({
      arm, task, replicate: i + 1, input: prepare(root, arm, task),
    }))));
    const runs = [];
    for (const job of jobs) runs.push(await measure(job, execute));
    return { runner, ...(model ? { model } : {}), tasks, replicates, runs, ...summarize(runs, minGain) };
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 });
  }
}

function createPiExecutor(model, thinking) {
  const capabilities = ["read", "write", "exec"];
  const adapter = builtinAgents.pi.createAdapter();
  return async ({ cwd, builtinDir, prompt }) => {
    const problem = builtinAgents.pi.checkDispatch?.(cwd, cwd, "", capabilities);
    if (problem) throw new Error(problem);
    const runDir = mkdtempSync(join(tmpdir(), "session-"));
    try {
      const selected = standardsForStage(loadStandards(cwd, builtinDir), "implement");
      const sections = [
        "你是代码实现执行者。直接修改当前工作目录中的代码文件完成需求，并用 node 命令核对结果。最后一条消息简洁说明改动与核对结果。",
        ...selected.map((item) => `<standard path="${item.path}" title="${item.title}">\n${item.body}\n</standard>`),
      ];
      writeFileSync(join(runDir, "system.md"), `${sections.join("\n\n")}\n`);
      const startedAt = new Date().toISOString();
      const startedMs = Date.now();
      const session = adapter.createSession({
        dir: runDir, root: cwd, cwd, model, thinking: thinking ?? null, capabilities, report: {},
      });
      const startError = await session.start();
      if (startError) throw new Error(typeof startError === "string" ? startError : startError.resumeFailure);
      try {
        const result = await session.prompt(prompt);
        const elapsedMs = Date.now() - startedMs;
        const usage = collectRunUsage(runDir, runDir, {
          id: "run", stage: "implement", agent: "pi", startedAt, endedAt: new Date().toISOString(),
          verdict: null, failure: result.failure, requirementDigest: "run", changedPaths: [],
          sessionFile: session.sessionFile, resumeId: session.resumeId,
        }, session.sessionFile, model);
        const tokens = usage.length ? usage.reduce((sum, item) => sum + item.usage.totalTokens, 0) : null;
        if (result.failure) throw new Error(result.failure);
        return { reworks: 0, elapsedMs, tokens };
      } finally {
        await session.stop();
      }
    } finally {
      rmSync(runDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 });
    }
  };
}

const help = `用法：node scripts/eval/run.mjs [选项]
  --runner NAME       执行器：mock（默认）或 pi（调用真实 Pi 模型）
  --model MODEL       --runner pi 用的 provider/模型（省略时取 .knit/workflow.yaml 顶层 model）
  --thinking LEVEL    --runner pi 用的思考等级（可选）
  --dry-run           等同 --runner mock
  --arms LIST         逗号分隔，默认 ${arms.join(",")}
  --tasks LIST        逗号分隔，默认 ${Object.keys(fixtures).join(",")}
  --replicates N      每组每任务重复次数，默认 1
  --min-gain N        full 相对各精简组所需的最小通过率增量（百分点），默认 5
  --out DIR           报告目录，默认新建临时结果目录
  --help              显示帮助`;

function select(list, allowed, option) {
  const values = list?.split(",") ?? allowed;
  if (values.some((value) => !allowed.includes(value)) || new Set(values).size !== values.length) {
    throw new Error(`--${option} 需要不重复的选项，可用 ${allowed.join(",")}`);
  }
  return values;
}

async function main() {
  const { values } = parseArgs({ options: {
    runner: { type: "string", default: "mock" }, "dry-run": { type: "boolean" }, help: { type: "boolean" },
    model: { type: "string" }, thinking: { type: "string" },
    arms: { type: "string" }, tasks: { type: "string" }, out: { type: "string" },
    replicates: { type: "string", default: "1" }, "min-gain": { type: "string", default: "5" },
  } });
  if (values.help) return console.log(help);
  const runner = values["dry-run"] ? "mock" : values.runner;
  if (runner !== "mock" && runner !== "pi") throw new Error("--runner 仅支持 mock 或 pi");
  const replicates = Number(values.replicates);
  if (!Number.isSafeInteger(replicates) || replicates < 1) throw new Error("--replicates 需要正整数");
  const minGain = Number(values["min-gain"]);
  if (!values["min-gain"].trim() || !Number.isFinite(minGain) || minGain < 0 || minGain > 100) throw new Error("--min-gain 需要 0 至 100 的百分点数");
  const model = runner === "pi" ? (values.model ?? readWorkflow(resolve(here, "../..")).workflow?.model ?? null) : null;
  if (runner === "pi" && !model) throw new Error("--runner pi 需要 --model provider/模型，或在 .knit/workflow.yaml 顶层配置 model");
  const execute = runner === "pi" ? createPiExecutor(model, values.thinking) : undefined;
  const report = await runExperiment({
    selectedArms: select(values.arms, arms, "arms"),
    tasks: select(values.tasks, Object.keys(fixtures), "tasks"),
    replicates, minGain, runner, model,
  }, execute);
  const out = values.out ? resolve(values.out) : mkdtempSync(join(tmpdir(), "knit-results-"));
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2) + "\n");
  const table = markdown(report);
  writeFileSync(join(out, "report.md"), table);
  console.log(`${table}\n报告目录 ${out}`);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
