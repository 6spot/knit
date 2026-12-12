import { RUNS_DIR } from "../dist/contracts/task.js";
import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { PiExecutionAdapter } from "../dist/adapters/pi/execution.js";
import { inspectNativeSessionFile } from "../dist/adapters/pi/native-file.js";
import { RexPaneHost } from "../dist/adapters/rex/pane.js";
import { loadConfig } from "../dist/application/project-config.js";
import { waitRun } from "../dist/application/run-control.js";
import { executeRun, runInPane } from "../dist/application/run-execute.js";
import { finishRun } from "../dist/application/run-finish.js";
import { prepareRun } from "../dist/application/run-prepare.js";
import { buildTaskStatus, statusLines } from "../dist/application/session-context.js";
import { readyTask as confirmTask } from "../dist/application/task-lifecycle.js";
import { readTask } from "../dist/application/task-store.js";
import { parseWorkflow } from "../dist/domain/workflow.js";
import { agents, readyTask, runProject, worktreeLine, worktreeOf } from "./helpers/run.mjs";

// macOS 的系统 git 是工具链启动器。让临时仓库的 Git 调用直接使用同一安装的可执行文件。
if (process.platform === "darwin") process.env.PATH = `${execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim()}:${process.env.PATH}`;

const CLI = fileURLToPath(new URL("../dist/cli/knit.js", import.meta.url));
const FAKE_PI = fileURLToPath(new URL("./helpers/fake-pi.mjs", import.meta.url));
const FAKE_REX = fileURLToPath(new URL("./helpers/fake-rex.mjs", import.meta.url));
const lastRun = (dir, task) => JSON.parse(readFileSync(join(dir, task.dir, "record.json"), "utf8")).runs.at(-1);
const processesOf = (runId) => spawnSync("pgrep", ["-f", runId], { encoding: "utf8" }).stdout.split("\n").filter(Boolean);

/** 用主会话的 REX_BLOCK 和 PATH 上的假 rex 派发。 */
function inRex(t, dir, environment = {}) {
  const outside = mkdtempSync(join(tmpdir(), "knit-fake-rex-"));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  symlinkSync(FAKE_REX, join(outside, "rex"));
  mkdirSync(join(outside, "rex-home", "layers"), { recursive: true });
  const env = {
    ...process.env,
    PATH: `${outside}${delimiter}${process.env.PATH}`,
    REX_BLOCK: "block:main",
    KNIT_FAKE_REX: join(outside, "rex-home"),
    KNIT_PI_BIN: FAKE_PI,
    KNIT_FAKE_PI: join(outside, "script.json"),
    KNIT_FAKE_PI_LOG: join(outside, "log.jsonl"),
    ...environment,
  };
  const jsonLines = (file) =>
    existsSync(file)
      ? readFileSync(file, "utf8")
          .split("\n")
          .filter((line) => line !== "")
          .map((line) => JSON.parse(line))
      : [];
  return {
    env,
    outside,
    script: (script) => writeFileSync(env.KNIT_FAKE_PI, JSON.stringify(script)),
    rexFails: (method) => writeFileSync(join(env.KNIT_FAKE_REX, "fail"), method),
    calls: () => jsonLines(join(env.KNIT_FAKE_REX, "calls.jsonl")),
    panes: () => readdirSync(join(env.KNIT_FAKE_REX, "layers")),
    piLog: () => jsonLines(env.KNIT_FAKE_PI_LOG),
    knit: (...args) => new Promise((resolve, reject) => {
      execFile(process.execPath, [CLI, ...args, "--dir", dir], { env }, (error, stdout, stderr) => {
        if (error && typeof error.code !== "number") return reject(error);
        resolve({ code: error?.code ?? 0, stdout, stderr });
      });
    }),
  };
}
/** 每 50 毫秒看一次，最多等 20 秒。 */
async function waitUntil(done, what) {
  for (let tries = 0; tries < 400; tries += 1) {
    if (done()) return;
    await sleep(50);
  }
  assert.fail(`等了 20 秒：${what}`);
}
function status(root, task) {
  const loaded = readTask(root, task.id).task;
  const workflow = parseWorkflow(readFileSync(join(root, ".knit/workflow.yaml"), "utf8")).workflow;
  return statusLines(buildTaskStatus(root, loaded.stored.dir, workflow, loaded.document, loaded.record)).join("\n") + "\n";
}

/** 派发并返回这次执行。 */
async function start(rex, dir, task, ...args) {
  const started = await rex.knit("run", "start", task.id, "--step", ...args);
  assert.equal(started.code, 0, started.stderr);
  return lastRun(dir, task);
}
/** 等这次执行在记录里结束、它的进程都退出；返回记录里的这一项。 */
async function finished(dir, task, runId) {
  await waitUntil(() => lastRun(dir, task).endedAt !== null, `执行 ${runId} 结束`);
  await waitUntil(() => processesOf(runId).length === 0, `执行 ${runId} 的进程退出`);
  return lastRun(dir, task);
}

const fallbackReasons = {
  deleted: /文件不存在/,
  corrupt: /文件损坏/,
  truncated: /缺少历史交接/,
  changed: /摘要已变更/,
  standards: /适用规范已有更新/,
  "no-resume-id": /没有匹配的可恢复执行/,
  "other-agent": /没有匹配的可恢复执行/,
};

function resumeHistory(t) {
  const root = runProject(t);
  const workflowFile = join(root, ".knit/workflow.yaml");
  writeFileSync(workflowFile, readFileSync(workflowFile, "utf8").replace("  implement:", "  implement:\n    resume: true")
    .replace("    name: 审查", "    name: 审查\n    executors: [{id: first}, {id: second}]").replace("    tools: [read, write, exec]\n    report:", "    tools: [read]\n    report:"));
  const workflow = parseWorkflow(readFileSync(workflowFile, "utf8")).workflow;
  const config = loadConfig(root).config;
  const task = readyTask(root);
  const realPi = new PiExecutionAdapter(FAKE_PI);

  const first = prepareRun({ root, taskId: task.id, workflow, config, model: null });
  assert.deepEqual(first.problems, []);
  const firstDir = join(root, first.run.dir);
  const firstSession = join(firstDir, "session", "fake.jsonl");
  mkdirSync(join(firstDir, "session"), { recursive: true });
  writeFileSync(firstSession, [
    { type: "session", version: 3, id: "sess-first", cwd: first.run.worktree.path },
    { type: "model_change", id: "30caa012", parentId: null, provider: "fake", modelId: "model" },
    { type: "message", message: { role: "system", content: "", sections: { addendum: `<addendum>\n${readFileSync(join(firstDir, "system.md"), "utf8").trim()}\n</addendum>` } } },
    { type: "message", message: { role: "user", content: [{ type: "text", text: readFileSync(join(firstDir, "message.md"), "utf8") }] } },
    { type: "message", message: { role: "assistant", content: [{ type: "text", text: "做完了。" }], stopReason: "stop" } },
  ].map((entry) => `${JSON.stringify(entry)}\n`).join(""));
  writeFileSync(join(firstDir, "report.md"), "做完了。");
  assert.deepEqual(finishRun({ root, taskId: task.id, runId: first.run.id, workflow, agents,
    verdict: null, failure: null, sessionFile: firstSession, resumeId: firstSession }), []);

  const review = prepareRun({ root, taskId: task.id, workflow, config, model: null });
  assert.deepEqual(review.problems, []);
  for (const run of review.runs) {
    writeFileSync(join(root, run.dir, "report.md"), '审查发现问题\n```json\n{"verdict":"changes_requested"}\n```');
    assert.deepEqual(finishRun({ root, taskId: task.id, runId: run.id, workflow, agents,
      verdict: "changes_requested", failure: null, sessionFile: null }), []);
  }
  const baseline = [join(root, task.dir, "task.md"), join(root, task.dir, "record.json"), firstSession]
    .map((path) => [path, readFileSync(path)]);
  return { root, workflow, config, task, realPi, first, firstSession, baseline };
}

// 七种回退都从同一份已结算的真实双人审查开始。子测试串行，并在退出时还原其输入。
test("Pi 续聊回退", async (suite) => {
  const { root, workflow, config, task, realPi, first, firstSession, baseline } = resumeHistory(suite);
  for (const mode of Object.keys(fallbackReasons)) {
    await suite.test(`Pi 续聊回退轻测：${mode}`, async (t) => {
      t.after(() => {
        baseline.forEach(([path, contents]) => writeFileSync(path, contents));
        rmSync(join(first.run.worktree.path, "repair.txt"), { force: true });
        if (mode === "standards") rmSync(join(root, ".knit/standards"), { recursive: true, force: true });
      });
      if (mode === "standards") {
        mkdirSync(join(root, ".knit/standards"), { recursive: true });
        writeFileSync(join(root, ".knit/standards/pitfalls.md"), "## implement\n\n刚补充的注意事项\n");
      }
      if (mode === "no-resume-id" || mode === "other-agent") {
        const path = join(root, task.dir, "record.json");
        const record = JSON.parse(readFileSync(path, "utf8"));
        if (mode === "no-resume-id") record.runs[0].resumeId = null;
        if (mode === "other-agent") record.runs[0].agent = "antigravity";
        writeFileSync(path, JSON.stringify(record));
      }
      if (mode === "deleted") {
        rmSync(firstSession);
        assert.equal(inspectNativeSessionFile(firstSession).exists, false);
        assert.match(realPi.checkResume(firstSession, first.run.worktree.path), fallbackReasons.deleted);
      }
      if (mode === "corrupt") {
        writeFileSync(firstSession, "broken\n", { flag: "a" });
        assert.equal(inspectNativeSessionFile(firstSession).problem, "invalid_entry");
        assert.match(realPi.checkResume(firstSession, first.run.worktree.path), fallbackReasons.corrupt);
      }
      if (mode === "truncated") {
        const lines = readFileSync(firstSession, "utf8").trimEnd().split("\n");
        const firstMessage = lines.findIndex((line) => JSON.parse(line).type === "message");
        assert.ok(firstMessage > 1);
        writeFileSync(firstSession, `${lines.slice(0, firstMessage).join("\n")}\n`);
        assert.equal(inspectNativeSessionFile(firstSession).hasConversation, false);
        assert.match(realPi.checkResume(firstSession, first.run.worktree.path), fallbackReasons.truncated);
      }
      if (mode === "changed") {
        const path = join(root, task.dir, "task.md");
        writeFileSync(path, readFileSync(path, "utf8").replace("加一个问候语。", "修改后的问候语。"));
        assert.equal(confirmTask(root, task.id).kind, "ready");
      }

      const prepared = prepareRun({ root, taskId: task.id, workflow, config, model: null, instruction: "修复两处边界" });
      assert.deepEqual(prepared.problems, []);
      const dir = join(root, prepared.run.dir);
      t.after(() => rmSync(dir, { recursive: true, force: true }));
      assert.equal(existsSync(join(dir, "resume-id.txt")), ["deleted", "corrupt", "truncated"].includes(mode));

      const observed = [];
      const memoryAgents = {
        ...agents,
        pi: {
          ...agents.pi,
          createAdapter: () => ({
            checkResume: (resumeId, cwd) => realPi.checkResume(resumeId, cwd),
            createSession: (launch) => {
              const freshSession = join(launch.dir, "session", "fresh.jsonl");
              return {
                sessionFile: freshSession,
                resumeId: freshSession,
                start: async () => null,
                prompt: async (message) => {
                  observed.push({ resume: launch.resume, message });
                  writeFileSync(join(launch.cwd, "repair.txt"), mode);
                  return { report: "做完了。", failure: null };
                },
                stop: async () => {},
              };
            },
            paneCommand: () => null,
          }),
        },
      };
      assert.deepEqual(await executeRun({ root, taskId: task.id, runId: prepared.run.id, workflow, model: prepared.run.model, agents: memoryAgents }), []);

      const repair = lastRun(root, task);
      const loaded = readTask(root, task.id);
      assert.equal(loaded.kind, "loaded");
      const status = `${statusLines(buildTaskStatus(root, loaded.task.stored.dir, workflow, loaded.task.document, loaded.task.record)).join("\n")}\n`;
      assert.equal(observed.length, 1);
      assert.equal(observed[0].resume, undefined);
      assert.equal(observed[0].message, readFileSync(join(dir, "message.md"), "utf8"));
      assert.deepEqual(repair.changedPaths, ["repair.txt"]);
      assert.notEqual(repair.resumeId, firstSession);
      assert.match(observed[0].message, /修复两处边界/);
      assert.match(readFileSync(join(dir, "system.md"), "utf8"), /你是实现环节的执行者/);
      assert.match(readFileSync(join(dir, "message.md"), "utf8"), /<task /);
      assert.equal(readFileSync(join(dir, "report.md"), "utf8"), "做完了。");
      assert.ok(status.includes(`会话记录: ${repair.sessionFile}\n`));
      if (mode === "standards") assert.match(readFileSync(join(dir, "system.md"), "utf8"), /刚补充的注意事项/);
      assert.match(status, fallbackReasons[mode]);
      assert.match(readFileSync(join(dir, "worker.log"), "utf8"), fallbackReasons[mode]);
    });
  }
});

test("同一宿主打开两个窗格时各自等待、读取结果并关闭", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "knit-pane-host-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const panes = new Map();
  const closed = [];
  const host = {
    open({ cwd, label }) {
      const pane = Promise.withResolvers();
      panes.set(label, pane);
      writeFileSync(join(cwd, "pane.json"), JSON.stringify({ pid: 2147483647, start: null }));
      writeFileSync(join(cwd, "outcome.json"), JSON.stringify({ verdict: "pass", failure: null, sessionFile: join(cwd, "session.jsonl"), resumeId: null }));
      return pane;
    },
    waitClosed: (pane) => pane.promise,
    close: (pane) => closed.push(pane),
  };
  const agent = { paneCommand: () => ["fixture"], createSession: () => assert.fail("窗格已经启动") };
  const [first, second] = ["first", "second"].map((runId) => {
    const dir = join(root, runId);
    mkdirSync(dir);
    return runInPane({ host, agent, runId, launch: { root, cwd: dir, dir, model: null, thinking: null, capabilities: null, report: {} } });
  });
  const secondPane = panes.get("knit second");
  secondPane.resolve();
  assert.equal((await second).sessionFile, join(root, "second/session.jsonl"));
  assert.deepEqual(closed, [secondPane]);
  const firstPane = panes.get("knit first");
  firstPane.resolve();
  assert.equal((await first).sessionFile, join(root, "first/session.jsonl"));
  assert.deepEqual(closed, [secondPane, firstPane]);
});

test("关窗后 rex wait 无响应时中止等待并记录超时，不丢失回执也不阻断回退", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "knit-pane-timeout-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: Date.now() });
  const calls = [];
  const host = {
    open: () => 1,
    waitClosed(pane, signal) {
      signal.addEventListener("abort", () => calls.push("abort"));
      queueMicrotask(() => t.mock.timers.tick(20_001));
      return new Promise(() => {});
    },
    close() { calls.push("close"); queueMicrotask(() => t.mock.timers.tick(2_001)); },
  };
  const fallback = await runInPane({ host, runId: "timeout", launch: { dir, cwd: dir }, agent: { paneCommand: () => ["fixture"] } });
  assert.deepEqual(calls.splice(0), ["close", "abort"]);
  assert.equal(fallback, null);

  writeFileSync(join(dir, "pane.json"), JSON.stringify({ pid: 2147483647, start: null }));
  const noOutcome = await runInPane({ host, runId: "timeout", launch: { dir, cwd: dir }, agent: { paneCommand: () => ["fixture"] } });
  assert.deepEqual(calls.splice(0), ["close", "abort"]);
  assert.equal(noOutcome.failure, "执行者的窗格关掉了，没有交报告");

  writeFileSync(join(dir, "outcome.json"), JSON.stringify({ verdict: "pass", failure: null, sessionFile: null, resumeId: null }));
  const completed = await runInPane({ host, runId: "timeout", launch: { dir, cwd: dir }, agent: { paneCommand: () => ["fixture"] } });
  assert.deepEqual(calls.splice(0), ["close", "abort"]);
  assert.deepEqual({ verdict: completed.verdict, failure: completed.failure }, { verdict: "pass", failure: null });

  assert.match(readFileSync(join(dir, "worker.log"), "utf8"), /rex wait 超时\n\s+at /);
});

test("RexPaneHost.waitClosed 收到中止信号时立即终止 rex wait 进程", { timeout: 5_000 }, async (t) => {
  const bin = mkdtempSync(join(tmpdir(), "knit-rex-abort-"));
  const savedPath = process.env.PATH;
  t.after(() => {
    process.env.PATH = savedPath;
    rmSync(bin, { recursive: true, force: true });
  });
  const pidFile = join(bin, "wait.pid");
  writeFileSync(join(bin, "rex"), `#!${process.execPath}
import { renameSync, writeFileSync } from "node:fs";
const pidFile = ${JSON.stringify(pidFile)};
const tempFile = pidFile + ".tmp";
writeFileSync(tempFile, String(process.pid));
renameSync(tempFile, pidFile);
setInterval(() => {}, 10_000);
`, { mode: 0o755 });
  process.env.PATH = `${bin}${delimiter}${savedPath}`;
  const host = new RexPaneHost("block:main");
  const controller = new AbortController();
  const waiting = host.waitClosed({ layerId: "layer:1", blockId: "block:1" }, controller.signal);
  await waitUntil(() => existsSync(pidFile), "假 rex wait 启动");
  const pid = Number(readFileSync(pidFile, "utf8"));
  controller.abort();
  await waiting;
  await waitUntil(() => {
    try { process.kill(pid, 0); return false; } catch (error) { return error.code === "ESRCH"; }
  }, `rex wait 进程 ${pid} 退出`);
});

test("run start 和已准备的 worker 都在启动客户端前拒绝非法 run.mode", async (t) => {
  const root = runProject(t);
  const pending = readyTask(root);
  const workflow = parseWorkflow(readFileSync(join(root, ".knit/workflow.yaml"), "utf8")).workflow;
  const prepared = prepareRun({ root, taskId: pending.id, workflow, config: loadConfig(root).config, model: null });
  assert.deepEqual(prepared.problems, []);

  const task = readyTask(root);
  const rex = inRex(t, root);
  rex.script({});
  writeFileSync(join(root, ".knit/config.json"), JSON.stringify({ run: { mode: "rex" } }));
  for (const args of [["start", task.id], ["worker", prepared.run.id, "--task", pending.id]]) {
    const result = await rex.knit("run", ...args);
    assert.equal(result.code, 1, result.stderr);
    assert.match(result.stderr, /^\.knit\/config\.json：字段 run\/mode /);
  }
  assert.equal(existsSync(worktreeOf(root, task)), false);
  assert.equal(lastRun(root, task), undefined);
  assert.deepEqual(rex.calls(), []);
  assert.deepEqual(rex.piLog(), []);
});

test("Pi 执行文件缺失时 CLI 在建立 Worktree 前拒绝派发", async (t) => {
  const root = runProject(t);
  const task = readyTask(root);
  const rex = inRex(t, root, { KNIT_PI_BIN: join(root, "missing-pi") });
  const result = await rex.knit("run", "start", task.id);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr + result.stdout, /找不到 Pi 可执行文件.*missing-pi/);
  assert.equal(existsSync(worktreeOf(root, task)), false);
  assert.equal(lastRun(root, task), undefined);
});

test("CLI 后台读取助手消息被拒后记录失败并回收本次进程", async (t) => {
  const root = runProject(t);
  const task = readyTask(root);
  const rex = inRex(t, root, { REX_BLOCK: "" });
  rex.script({ rejectText: true });
  const ended = await finished(root, task, (await start(rex, root, task)).id);
  assert.match(ended.failure, /get_last_assistant_text 被拒绝: assistant text unavailable/);
  const dir = join(root, RUNS_DIR, ended.id);
  assert.match(readFileSync(join(dir, "worker.log"), "utf8"), /assistant text unavailable\n\s+at PiAgentRuntime/);
  assert.equal(existsSync(join(dir, "report.md")), false);
  assert.equal(rex.piLog().filter(entry => entry.message).length, 1);
});

test("Pi 续聊窗格本轮只有用户消息时不提交历史报告，模型缺失只启动一次", async (t) => {
  const { root, task } = resumeHistory(t);
  const rex = inRex(t, root);
  for (const failStart of [false, true]) {
    const cursor = rex.piLog().length;
    rex.script({ nativeSession: true, noAssistant: true, failStart });
    const ended = await finished(root, task, (await start(rex, root, task, "--instruction", "继续核对报告")).id);
    const log = rex.piLog().slice(cursor);
    assert.equal(log.filter(entry => entry.args).length, 1);
    assert.ok(log[0].args.includes("--session"));
    assert.match(ended.failure, failStart ? /没有模型/ : /没有给出报告/);
    assert.equal(log.filter(entry => entry.message).length, failStart ? 0 : 2);
    if (!failStart) assert.equal(readFileSync(join(root, RUNS_DIR, ended.id, "report.md"), "utf8"), "");
  }
});

// 每个子测试有自己的仓库、假 Rex 和 Pi 脚本，组结束后一起释放临时 KNIT_HOME。
test("独立窗格中的派发、续聊与补报", { concurrency: 6 }, async (suite) => {
  const cases = [];
  const check = (...args) => cases.push(suite.test(...args));

  check("后台进程不在了、窗格里的执行者还在时，状态里指出窗格", async (t) => {
    const dir = runProject(suite);
    const task = readyTask(dir);
    const rex = inRex(t, dir);
    rex.script({ waitFor: join(rex.outside, "never") });

    const run = await start(rex, dir, task);
    // 等到执行者收到第一条消息：窗格里的 Pi 登记之后还要看一眼后台进程在不在，那之前杀掉后台进程它会自己退出。
    await waitUntil(() => rex.piLog().some((line) => line.message !== undefined), "执行者在窗格里收到第一条消息");
    const { pid } = JSON.parse(readFileSync(join(dir, RUNS_DIR, run.id, "worker.json"), "utf8"));
    process.kill(pid, "SIGKILL");
    await waitUntil(() => spawnSync("kill", ["-0", String(pid)]).status !== 0, `后台进程 ${pid} 退出`);

    const status = await rex.knit("run", "status", task.id);
    assert.equal(
      status.stdout,
      `任务: 加问候语（${task.id}）\n工种: feature\n状态: active(implement)\n${worktreeLine(dir, task)}` +
        `执行 ${run.id} 的进程已经不在了，没有正常结束；运行 knit run cancel ${task.id} 记为失败\nAgent: pi\n` +
        `日志: ${RUNS_DIR}/${run.id}/worker.log\n` +
        `窗格: Rex 里标着 knit ${run.id} 的浮动窗格还开着，执行者还在里面；knit run cancel 会把它一起停掉\n`,
    );

    const cancelled = await rex.knit("run", "cancel", task.id);
    assert.equal(cancelled.stdout, `加问候语（${task.id}）的执行 ${run.id} 进程已经不在了，已记为失败\n改动文件: 0 个\n`);
    await waitUntil(() => processesOf(run.id).length === 0, `执行 ${run.id} 的进程退出`);
  });

  check("显式 auto 时可在窗格里中止执行者，继续输入后交回报告", async (t) => {
    const dir = runProject(suite);
    writeFileSync(join(dir, ".knit/config.json"), JSON.stringify({ run: { mode: "auto" } }));
    const task = readyTask(dir);
    const rex = inRex(t, dir);
    const resume = join(rex.outside, "resume");
    rex.script({ aborted: true, resumeOn: resume, texts: ["接着做完了。"] });

    const run = await start(rex, dir, task);
    await waitUntil(() => rex.piLog().some((line) => line.notify !== undefined), "扩展提示执行者被中止");
    const activityDir = join(dir, RUNS_DIR, run.id);
    const attempt = readFileSync(join(activityDir, "current-attempt"), "utf8");
    assert.equal(JSON.parse(readFileSync(join(activityDir, `activity-${attempt}.json`), "utf8")).last, "input");
    await sleep(300);

    assert.equal(lastRun(dir, task).endedAt, null);
    const status = await rex.knit("run", "status", task.id);
    assert.match(status.stdout, new RegExp(`\\n正在跑: 实现（${run.id}），开始于 .*\\n会话记录: .*\\nAgent: pi\\n窗格: Rex 里标着 knit ${run.id} 的浮动窗格（最小化着）\\n$`));
    assert.ok(!existsSync(join(dir, RUNS_DIR, run.id, "report.md")));

    writeFileSync(resume, "");
    const ended = await finished(dir, task, run.id);
    assert.equal(ended.failure, null);
    assert.equal(existsSync(join(activityDir, "current-attempt")), false);
    assert.equal(readFileSync(join(dir, RUNS_DIR, run.id, "report.md"), "utf8"), "接着做完了。");
    assert.equal(rex.piLog().filter((line) => line.args !== undefined).length, 1);
    assert.equal(ended.sessionFile, `${RUNS_DIR}/${run.id}/session/fake.jsonl`);
    assert.deepEqual(rex.panes(), []);
  });

  check("取消时窗格里的执行者也被停掉；窗格被关掉时记为失败", async (t) => {
    const dir = runProject(suite);
    const task = readyTask(dir);
    const rex = inRex(t, dir);
    rex.script({ writes: [{ path: "src/a.ts", content: "export const a = 1;\n" }], waitFor: join(rex.outside, "never") });

    const first = await start(rex, dir, task);
    await waitUntil(() => existsSync(join(worktreeOf(dir, task), "src/a.ts")), "假 Pi 写出 src/a.ts");
    // 后台进程和窗格里的假 Pi。
    assert.equal(processesOf(first.id).length, 2);
    const cancelled = await rex.knit("run", "cancel", task.id);

    assert.equal(cancelled.code, 0, cancelled.stderr);
    assert.equal(cancelled.stdout, `已取消 加问候语（${task.id}）的执行 ${first.id}\n改动文件: 1 个\n`);
    assert.equal(lastRun(dir, task).failure, "已取消");
    assert.equal(processesOf(first.id).length, 0);

    const second = await start(rex, dir, task);
    await waitUntil(() => existsSync(join(dir, RUNS_DIR, second.id, "pane.json")), "执行者在窗格里开始");
    const layer = rex.calls().findLast((args) => args.includes("session.new_layer"));
    assert.equal(JSON.parse(layer.at(-1)).layout.block.label, `knit ${second.id}`);
    // 用户把窗格关掉。假的 rex 没有常驻的服务，第一次被取消的窗格的文件还留着，新的排在最后。
    const layerId = `layer:${rex.panes().at(-1).replace(".json", "")}`;
    const closed = spawnSync(FAKE_REX, ["--autostart=false", "api", "call", "-s", rex.env.REX_BLOCK, "session.close_layer", JSON.stringify({ layer_id: layerId })], {
      encoding: "utf8", env: rex.env,
    });
    assert.equal(closed.status, 0, closed.stderr);
    const ended = await finished(dir, task, second.id);
    assert.equal(ended.failure, "执行者的窗格关掉了，没有交报告");
    assert.deepEqual(rex.piLog().filter((line) => line.shutdownSignal).map((line) => line.shutdownSignal), ["SIGTERM", "SIGHUP"]);
  });

  check("取消窗格执行时连执行者启动的子进程一起停止", async (t) => {
    const dir = runProject(suite);
    const task = readyTask(dir);
    const rex = inRex(t, dir);
    rex.script({ child: true, waitFor: join(rex.outside, "never") });
    const run = await start(rex, dir, task);
    t.after(() => spawnSync("pkill", ["-9", "-f", run.id]));
    await waitUntil(() => processesOf(run.id).length === 3, "后台进程、窗格客户端和它的子进程都在跑");

    const cancelled = await rex.knit("run", "cancel", task.id);

    assert.equal(cancelled.code, 0, cancelled.stderr);
    assert.equal(lastRun(dir, task).failure, "已取消");
    assert.equal(processesOf(run.id).length, 0);
    assert.match((await rex.knit("run", "wait", task.id)).stdout, /^失败: 已取消$/m);
  });

  check("执行者还没有在窗格里开始就取消时，它不会再开始", async (t) => {
    const dir = runProject(suite);
    const task = readyTask(dir);
    const rex = inRex(t, dir);
    const startOn = join(rex.outside, "start");
    rex.script({ startOn, writes: [{ path: "src/a.ts", content: "export const a = 1;\n" }] });

    const run = await start(rex, dir, task);
    t.after(() => spawnSync("pkill", ["-9", "-f", run.id]));
    const paneFile = join(dir, RUNS_DIR, run.id, "pane.json");
    await waitUntil(() => rex.panes().length === 1, "窗格开出来");
    const cancelled = await rex.knit("run", "cancel", task.id);

    assert.equal(cancelled.code, 0, cancelled.stderr);
    assert.equal(cancelled.stdout, `已取消 加问候语（${task.id}）的执行 ${run.id}\n改动文件: 0 个\n`);
    assert.ok(!existsSync(paneFile));
    // 窗格里的 Pi 这时才起来：后台进程已经不在了，它不发消息就退出。
    writeFileSync(startOn, "");
    await waitUntil(() => processesOf(run.id).length === 0, "窗格里的 Pi 退出");
    assert.ok(existsSync(paneFile), "晚启动的窗格客户端已登记");
    assert.deepEqual(rex.piLog().filter((line) => line.message !== undefined), []);
    assert.ok(!existsSync(join(dir, "src/a.ts")));
    assert.ok(!existsSync(join(worktreeOf(dir, task), "src/a.ts")));
  });

  for (const mode of ["rpc", "pane", "rejected", "fresh"]) {
    check(`实现经双人审查返工，Pi 会话模式 ${mode}`, async (t) => {
      const root = runProject(suite);
      const file = join(root, ".knit/workflow.yaml");
      writeFileSync(file, readFileSync(file, "utf8").replace("  implement:", "  implement:\n    resume: true")
        .replace("    name: 审查", "    name: 审查\n    executors: [{id: first}, {id: second}]").replace("    tools: [read, write, exec]\n    report:", "    tools: [read]\n    report:"));
      const task = readyTask(root);
      const rex = inRex(t, root, mode === "pane" ? {} : { REX_BLOCK: "" });
      const dispatch = async (script, ...args) => {
        rex.script({ nativeSession: true, ...script });
        const started = await rex.knit("run", "start", task.id, "--step", ...args);
        assert.equal(started.code, 0, started.stderr);
        if (script.waitFor) {
          try {
            await waitUntil(() => rex.piLog().some((line) => line.message?.includes("修复两处边界")), "返工指令已送达");
            assert.ok(started.stdout.includes(`knit run status ${task.id}`));
            const active = lastRun(root, task);
            const sessionPath = mode === "rejected" ? `${RUNS_DIR}/${active.id}/session/` : readFileSync(join(root, RUNS_DIR, active.id, "resume-id.txt"), "utf8");
            assert.ok(status(root, task).includes(`会话记录: ${sessionPath}\n`));
          } finally {
            writeFileSync(script.waitFor, "");
          }
        }
        const waited = await waitRun(root, task.id, undefined, undefined, { pollMs: 50 });
        assert.deepEqual(waited.problems, []);
        assert.ok(waited.task.record.runs.every((run) => run.endedAt !== null));
        const run = lastRun(root, task);
        assert.equal(run.failure, null, run.failure);
        return run;
      };
      const first = await dispatch({});
      assert.ok(first.resumeId && existsSync(first.resumeId));
      await dispatch({ texts: ['审查发现问题\n```json\n{"verdict":"changes_requested"}\n```'] });
      const reviews = JSON.parse(readFileSync(join(root, task.dir, "record.json"), "utf8")).runs.slice(-2);
      if (mode === "rpc") {
        mkdirSync(join(root, ".knit/standards"), { recursive: true });
        writeFileSync(join(root, ".knit/standards/pitfalls.md"), "## review\n\n刚补充的注意事项\n");
      }
      if (mode === "pane") writeFileSync(join(root, ".knit/agents/implement.md"), "你是实现环节的执行者。仅用于全新会话。\n");
      const repair = await dispatch({ rejectResume: mode === "rejected", writes: [{ path: "repair.txt", content: mode }],
        waitFor: ["rpc", "pane", "rejected"].includes(mode) ? join(rex.outside, "finish-repair") : undefined },
        "--instruction", "修复两处边界", ...(mode === "fresh" ? ["--fresh"] : []));
      const dir = join(root, RUNS_DIR, repair.id);
      const args = rex.piLog().findLast((line) => line.args).args;
      const message = rex.piLog().findLast((line) => line.message).message;
      const shown = status(root, task);
      assert.deepEqual(repair.changedPaths, ["repair.txt"]);
      assert.match(message, /修复两处边界/);
      assert.match(readFileSync(join(dir, "system.md"), "utf8"), /你是实现环节的执行者/);
      assert.match(readFileSync(join(dir, "message.md"), "utf8"), /<task /);
      assert.equal(readFileSync(join(dir, "report.md"), "utf8"), "做完了。");
      assert.ok(shown.includes(`会话记录: ${repair.sessionFile}\n`));
      if (["rpc", "pane"].includes(mode)) {
        assert.equal(repair.resumeId, first.resumeId);
        assert.equal(args[args.indexOf("--session") + 1], first.resumeId);
        assert.ok(args.includes("--append-system-prompt"));
        const systemFile = args[args.indexOf("--append-system-prompt") + 1];
        assert.equal(readFileSync(systemFile, "utf8"), readFileSync(join(root, RUNS_DIR, first.id, "system.md"), "utf8"));
        assert.equal(message, readFileSync(join(dir, "resume-message.md"), "utf8"));
        assert.doesNotMatch(message, /<task |加一个问候语|你是实现环节的执行者|审查发现问题/);
        for (const run of reviews) assert.ok(message.includes(join(root, RUNS_DIR, run.id, "report.md")));
        assert.match(message, /最后一条消息.*报告/);
        assert.match(shown, /续聊原会话/);
        return;
      }
      assert.notEqual(repair.resumeId, first.resumeId);
      assert.ok(args.includes("--append-system-prompt") && !args.includes("--session"));
      assert.equal(message, readFileSync(join(dir, "message.md"), "utf8"));
      const reason = { rejected: /启动失败/, fresh: /--fresh/ }[mode];
      assert.match(shown, reason);
      assert.match(readFileSync(join(dir, "worker.log"), "utf8"), reason);
    });
  }

  check("省略 run.mode 时仅凭 REX_BLOCK 在窗格里执行、等待并清理", async (t) => {
    const dir = runProject(suite);
    writeFileSync(join(dir, ".knit/config.json"), "{}");
    const task = readyTask(dir);
    const rex = inRex(t, dir);
    rex.script({ writes: [{ path: "src/a.ts", content: "export const a = 1;\n" }], texts: ["做完了。"] });

    const run = await start(rex, dir, task);
    const ended = await finished(dir, task, run.id);

    // 命令里的路径是解析过符号链接的项目根（macOS 的临时目录是一个符号链接）。
    const runDir = join(realpathSync(dir), RUNS_DIR, run.id);
    assert.deepEqual(
      { verdict: ended.verdict, failure: ended.failure, changedPaths: ended.changedPaths, sessionFile: ended.sessionFile },
      { verdict: null, failure: null, changedPaths: ["src/a.ts"], sessionFile: `${RUNS_DIR}/${run.id}/session/fake.jsonl` },
    );
    assert.equal(readFileSync(join(runDir, "report.md"), "utf8"), "做完了。");
    assert.equal(existsSync(join(runDir, "pane.json")), true);
    const calls = rex.calls();
    const api = ["--autostart=false", "api", "call", "-s", rex.env.REX_BLOCK];
    const params = calls.filter(([, command]) => command === "api").map((args) => JSON.parse(args.at(-1)));
    const [describe, layer, state, close] = params;
    assert.deepEqual(calls.map((args) => args[1] === "wait" ? args : args.slice(0, -1)), [
      [...api, "session.describe_block"],
      [...api, "session.new_layer"],
      [...api, "session.set_layer_state"],
      ["--autostart=false", "wait", state.layer_id.replace("layer:", "block:"), "-s", rex.env.REX_BLOCK],
      [...api, "session.close_layer"],
    ]);
    assert.ok(params.every((entry) => !Object.hasOwn(entry, "session_id")));
    assert.deepEqual(describe, { block_id: rex.env.REX_BLOCK });
    assert.equal(layer.window_id, "window:1");
    assert.equal(layer.focus, false);
    assert.equal(state.state, "minimized");
    assert.equal(close.layer_id, state.layer_id);
    const { label, options } = layer.layout.block;
    assert.equal(label, `knit ${run.id}`);
    assert.equal(options.cwd, worktreeOf(dir, task));
    assert.equal(readFileSync(join(worktreeOf(dir, task), "src/a.ts"), "utf8"), "export const a = 1;\n");
    assert.equal(existsSync(join(dir, "src/a.ts")), false);
    assert.equal(options.shell, undefined);
    assert.deepEqual(options.exit, { on_completion: true });
    const { command } = options;
    assert.deepEqual(command.slice(0, 3), ["/usr/bin/env", "-u", "PI_SESSION_ID"]);
    assert.ok(command.includes(`KNIT_PANE_DIR=${runDir}`));
    // 交互界面：没有 --mode，也没有 --no-themes；系统提示给的是文件。
    assert.ok(!command.includes("--mode") && !command.includes("--no-themes"));
    assert.equal(command[command.indexOf("--append-system-prompt") + 1], join(runDir, "system.md"));
    assert.equal(command[command.indexOf("--tools") + 1], "read,grep,find,ls,write,edit,bash");
    assert.deepEqual(rex.piLog().filter((line) => line.message !== undefined), [
      { message: readFileSync(join(runDir, "message.md"), "utf8") },
    ]);
    assert.deepEqual(rex.panes(), []);
  });

  [
    { name: "Rex 窗格传递主会话的思考等级", session: "high", paneExit: false, expected: "high" },
    { name: "Rex 窗格四处都没等级时不传 --thinking", session: undefined, paneExit: false, expected: null },
    { name: "Rex 窗格回退后台时保留思考等级", session: "high", paneExit: true, expected: "high" },
  ].forEach((scenario) => {
    check(scenario.name, async (t) => {
      const dir = runProject(suite);
      const task = readyTask(dir);
      const rex = inRex(t, dir, { PI_REASONING_LEVEL: scenario.session });
      rex.script({ paneExit: scenario.paneExit });

      assert.equal((await finished(dir, task, (await start(rex, dir, task)).id)).failure, null);
      const starts = rex.piLog().filter((line) => line.args !== undefined);
      assert.equal(starts.length, scenario.paneExit ? 2 : 1);
      starts.forEach(({ args }) => {
        assert.equal(args.includes("--thinking"), scenario.expected !== null);
        if (scenario.expected !== null) assert.equal(args[args.indexOf("--thinking") + 1], scenario.expected);
      });
    });
  });

  [
    { name: "缺少 REX_BLOCK 且遗留 REX_SESSION 时直接在后台执行", run: {}, env: { REX_BLOCK: undefined, REX_SESSION: "session:legacy" } },
    { name: "background 在有 REX_BLOCK 时也直接在后台执行", run: { mode: "background" }, env: {} },
  ].forEach((scenario) => {
    check(scenario.name, async (t) => {
      const dir = runProject(suite);
      writeFileSync(join(dir, ".knit/config.json"), JSON.stringify({ run: scenario.run }));
      const task = readyTask(dir);
      const rex = inRex(t, dir, scenario.env);
      rex.script({ texts: ["后台做完了。"] });

      const run = await finished(dir, task, (await start(rex, dir, task)).id);
      assert.equal(run.failure, null);
      assert.deepEqual(rex.calls(), []);
      const runDir = join(dir, RUNS_DIR, run.id);
      assert.equal(existsSync(join(runDir, "pane.json")), false);
      const { args } = rex.piLog()[0];
      assert.equal(args[args.indexOf("--mode") + 1], "rpc");
      assert.equal(readFileSync(join(runDir, "report.md"), "utf8"), "后台做完了。");
    });
  });

  check("窗格开不了时，照旧在后台执行", async (t) => {
    const dir = runProject(suite);
    const task = readyTask(dir, { verification: "self" });
    const rex = inRex(t, dir);
    rex.script({ writes: [{ path: "src/a.ts", content: "export const a = 1;\n" }] });
    rex.rexFails("session.new_layer");

    const first = await start(rex, dir, task);
    const ended = await finished(dir, task, first.id);

    assert.deepEqual({ failure: ended.failure, changedPaths: ended.changedPaths }, { failure: null, changedPaths: ["src/a.ts"] });
    assert.match(readFileSync(join(dir, RUNS_DIR, first.id, "worker.log"), "utf8"), /^Rex 窗格用不了（session\.new_layer：.*），改在后台执行\n$/);
    // 后台执行的 Pi 是 rpc 模式。
    assert.ok(rex.piLog()[0].args.includes("--mode"));
    assert.ok(!existsSync(join(dir, RUNS_DIR, first.id, "pane.json")));
  });

  check("窗格里的 Pi 没有开始就退出时，照旧在后台执行", async (t) => {
    const dir = runProject(suite);
    const task = readyTask(dir);
    const rex = inRex(t, dir);
    // 窗格里的那一次直接退出；后台的那一次不看 paneExit。
    rex.script({ paneExit: true, texts: ["后台做完了。"] });

    const run = await start(rex, dir, task);
    const ended = await finished(dir, task, run.id);

    assert.equal(ended.failure, null);
    assert.equal(readFileSync(join(dir, RUNS_DIR, run.id, "report.md"), "utf8"), "后台做完了。");
    assert.match(readFileSync(join(dir, RUNS_DIR, run.id, "worker.log"), "utf8"), /^Rex 窗格用不了（执行者没有在窗格里开始），改在后台执行\n$/);
    assert.deepEqual(rex.panes(), []);
  });

  check("窗格里的纯字符串报告去除首尾空白，读不出来时补报一次", async (t) => {
    const dir = runProject(suite);
    const task = readyTask(dir);
    const rex = inRex(t, dir);
    rex.script({});
    await finished(dir, task, (await start(rex, dir, task)).id);
    const pass = '审查通过。\n\n```json\n{ "verdict": "pass" }\n```';
    rex.script({ stringContent: true, texts: ["忘了写结论。", ` \n${pass}\n `] });

    const review = await start(rex, dir, task);
    const ended = await finished(dir, task, review.id);

    assert.deepEqual({ stage: ended.stage, verdict: ended.verdict, failure: ended.failure }, { stage: "review", verdict: "pass", failure: null });
    assert.equal(readFileSync(join(dir, RUNS_DIR, review.id, "report.md"), "utf8"), pass);
    const messages = rex.piLog().filter((line) => line.message !== undefined);
    assert.match(messages.at(-1).message, /^上一条消息里的报告读不出来：\n- 报告结尾没有能解析的 json 代码块\n/);
    assert.equal(messages.length, 3); // 实现一轮、审查一轮、补报一轮。
    assert.equal(rex.piLog().filter((line) => line.args !== undefined).length, 2); // 补报没有另起客户端。
  });

  check("窗格补报仍不合格时失败，只补一次并保留第二份报告", async (t) => {
    const dir = runProject(suite);
    const task = readyTask(dir);
    const rex = inRex(t, dir);
    rex.script({});
    await finished(dir, task, (await start(rex, dir, task)).id);
    const cursor = rex.piLog().length;
    rex.script({ texts: ["没有结论。", "还是没有结论。", '```json\n{"verdict":"pass"}\n```'] });

    const run = await start(rex, dir, task);
    const ended = await finished(dir, task, run.id);

    assert.equal(ended.verdict, null);
    assert.equal(ended.failure, "报告读不出来：报告结尾没有能解析的 json 代码块");
    assert.equal(readFileSync(join(dir, RUNS_DIR, run.id, "report.md"), "utf8"), "还是没有结论。");
    const log = rex.piLog().slice(cursor);
    assert.equal(log.filter((line) => line.args !== undefined).length, 1);
    assert.equal(log.filter((line) => line.message !== undefined).length, 2);
  });

  check("模型不认识时窗格里的执行记为启动失败，不回退", async (t) => {
    const dir = runProject(suite);
    const task = readyTask(dir);
    const rex = inRex(t, dir);
    rex.script({ failStart: true });

    const run = await start(rex, dir, task);
    const ended = await finished(dir, task, run.id);

    assert.equal(ended.failure, "执行者启动失败：Pi 里没有模型 fake/model");
    assert.equal(rex.piLog().filter((line) => line.message !== undefined).length, 0);
    assert.equal(readFileSync(join(dir, RUNS_DIR, run.id, "worker.log"), "utf8"), "");
  });

  check("模型请求出错时，窗格里记的失败原因和后台执行一样", async (t) => {
    const dir = runProject(suite);
    const task = readyTask(dir);
    const rex = inRex(t, dir);
    rex.script({ modelError: "Connection error." });

    const run = await start(rex, dir, task);
    const ended = await finished(dir, task, run.id);

    assert.equal(ended.failure, "执行者出错：Connection error.");
    assert.equal(rex.piLog().filter((line) => line.message !== undefined).length, 1);
    assert.ok(!existsSync(join(dir, RUNS_DIR, run.id, "report.md")));
  });

  check("模型请求先出错两次、重试之后成功时，窗格执行照常读报告和结论", async (t) => {
    const dir = runProject(suite);
    const task = readyTask(dir);
    const rex = inRex(t, dir);
    rex.script({});
    await finished(dir, task, (await start(rex, dir, task)).id);
    const logCursor = rex.piLog().length;
    const report = '审查通过。\n\n```json\n{ "verdict": "pass" }\n```';
    rex.script({ retryErrors: ["Claude: Service Unavailable (error)", "Claude: Service Unavailable (error)"], texts: [report] });

    const run = await start(rex, dir, task);
    const ended = await finished(dir, task, run.id);

    assert.deepEqual(
      { id: ended.id, stage: ended.stage, verdict: ended.verdict, failure: ended.failure },
      { id: run.id, stage: "review", verdict: "pass", failure: null },
    );
    assert.notEqual(ended.endedAt, null);
    assert.equal(readFileSync(join(dir, RUNS_DIR, run.id, "report.md"), "utf8"), report);
    assert.equal(
      rex.piLog().slice(logCursor).filter((line) => line.message !== undefined).length,
      1,
    );
  });

  await Promise.all(cases);
});
