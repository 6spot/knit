import { RUNS_DIR } from "../dist/contracts/task.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { appendBatchUsage } from "../dist/adapters/pi/bridge.js";
import { buildSessionContext, piNoticeLines, statusLines } from "../dist/application/session-context.js";
import { createTask, scanTasks } from "../dist/application/task-store.js";
import { loadBridge } from "./helpers/bridge.mjs";
import { knit } from "./helpers/cli.mjs";
import { commitAll, git } from "./helpers/git.mjs";
import { readyTask, runProject, worktreeLine } from "./helpers/run.mjs";

// macOS 的 /usr/bin/git 会再启动工具链中的 Git。临时仓库可以直接用同一安装。
if (process.platform === "darwin") process.env.PATH = `${git(process.cwd(), "--exec-path")}:${process.env.PATH}`;

const FAKE_PI = fileURLToPath(new URL("./helpers/fake-pi.mjs", import.meta.url));
const hint = "已派发的实现、验证等工作由执行者在后台完成。主会话只继续派发本批已确定的其余独立任务，派完立即结束当前轮，等待自动通知。等待期间不要轮询 wait 或 status。收到完成通知或用户新消息后再继续。";
const steer = { deliverAs: "steer", triggerTurn: true };
const text = (result) => result.content[0].text;
const widgetLines = (line, frame = "⠋") => [` <accent>${frame}</accent> ${line}`, ""];
const assertWidgetMounted = (entry) => {
  assert.equal(entry[0], "knit");
  assert.equal(typeof entry[1], "function");
  assert.deepEqual(entry[2], { placement: "aboveEditor" });
};
const usage = { input: 17, output: 5, cacheRead: 8, cacheWrite: 0, totalTokens: 30,
  cost: { input: 0.02, output: 0.03, cacheRead: 0.01, cacheWrite: 0, total: 0.06 } };

test("Pi 与 Antigravity 的混合批次按运行与模型补记，恢复和取消可重复处理", () => {
  const task = "k-000000000001";
  const piGroup = { provider: "p", model: "m", usage };
  const agyGroup = { provider: "antigravity", model: "m", usage: { ...usage, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  const members = [
    { id: "r-000000000001", stage: "review", endedAt: "now", usage: [piGroup, { ...piGroup, model: "m2" }] },
    { id: "r-000000000002", stage: "review", endedAt: null, usage: [agyGroup] },
    { id: "r-000000000003", stage: "review", endedAt: "now" },
  ];
  const entries = [{ type: "usage", kind: "knit", note: `${task} review ${members[0].id}`, ...piGroup }];
  const manager = { getEntries: () => entries, getBranch: () => [] };
  const pi = { appendUsage: (record) => entries.push({ type: "usage", ...record }) };
  appendBatchUsage({}, manager, task, members);
  assert.equal(entries.length, 1);
  appendBatchUsage(pi, manager, task, members);
  assert.equal(entries.length, 2);
  members[1].endedAt = "cancelled";
  appendBatchUsage(pi, manager, task, members);
  appendBatchUsage(pi, manager, task, members);
  assert.deepEqual(entries.map((entry) => [entry.note, entry.provider, entry.model, entry.usage.cost.total]), [
    [`${task} review ${members[0].id}`, "p", "m", 0.06], [`${task} review ${members[0].id}`, "p", "m2", 0.06],
    [`${task} review ${members[1].id}`, "antigravity", "m", 0],
  ]);
});

/** 保留 Pi 的调用 ID、原始 Bash 输出及错误位，允许测试延迟结果钩子。 */
async function shell(bridge, dir, command, toolCallId, parentToolCallId) {
  const event = { toolName: "bash", toolCallId, parentToolCallId, input: { command } };
  assert.equal(await bridge.fire("tool_call", event), undefined);
  const result = spawnSync("/bin/bash", ["-c", event.input.command], { cwd: dir, encoding: "utf8" });
  const output = result.stdout + result.stderr;
  const content = [{ type: "text", text: output }];
  const structuredContent = { output, truncated: false, exit_code: result.status, wall_time_seconds: 0.1 };
  return { result, finish: () => bridge.fire("tool_result", { ...event, content, structuredContent, isError: result.status !== 0 }) };
}
const lastRun = (dir, task) => JSON.parse(readFileSync(join(dir, task.dir, "record.json"), "utf8")).runs.at(-1);
/** 命令行里带着这次执行 id 的进程：后台进程和它启动的假 Pi。 */
const processesOf = (runId) => spawnSync("pgrep", ["-f", runId], { encoding: "utf8" }).stdout.split("\n").filter(Boolean);

/**
 * 加载了桥接的临时仓库，初始化生成的文件已经提交；执行者是假 Pi，照 `script(outside)` 做事，
 * `outside` 是项目外面的一个临时目录。
 * 桥接运行的 knit 继承这里设的环境变量，测试结束时改回去。
 */
async function bridged(t, script, options) {
  const dir = runProject(t);
  const bridge = await loadBridge(t, dir, options);
  commitAll(dir, "init");
  const outside = mkdtempSync(join(tmpdir(), "knit-fake-pi-"));
  const before = {
    KNIT_PI_BIN: process.env.KNIT_PI_BIN,
    KNIT_FAKE_PI: process.env.KNIT_FAKE_PI,
    KNIT_FAKE_PI_LOG: process.env.KNIT_FAKE_PI_LOG,
    PI_PROVIDER: process.env.PI_PROVIDER,
    PI_MODEL: process.env.PI_MODEL,
    PI_REASONING_LEVEL: process.env.PI_REASONING_LEVEL,
  };
  t.after(() => {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(outside, { recursive: true, force: true });
  });
  // 桥接在 Pi 里直接 spawn，不会拿到 bash 工具注入的会话模型。
  delete process.env.PI_PROVIDER;
  delete process.env.PI_MODEL;
  process.env.KNIT_PI_BIN = FAKE_PI;
  process.env.KNIT_FAKE_PI = join(outside, "script.json");
  process.env.KNIT_FAKE_PI_LOG = join(outside, "pi.jsonl");
  writeFileSync(process.env.KNIT_FAKE_PI, JSON.stringify(script(outside)));
  return { dir, bridge, outside };
}

/** 每 50 毫秒看一次，最多等 20 秒。 */
async function waitUntil(done, what) {
  for (let tries = 0; tries < 400; tries += 1) {
    if (done()) return;
    await sleep(50);
  }
  assert.fail(`等了 20 秒：${what}`);
}

[
  { name: "桥接 start 的 thinking 参数优先于 ctx.thinkingLevel", context: "high", override: "off", expected: "off" },
  { name: "桥接 start 没有当前等级时不沿用过期环境", context: undefined, override: undefined, expected: null },
].forEach((scenario) => {
  test(scenario.name, async (t) => {
    const { dir, bridge, outside } = await bridged(t, () => ({}));
    const task = readyTask(dir);
    process.env.PI_REASONING_LEVEL = "low";

    const started = await bridge.tool(
      "knit_run",
      { action: "start", step: true, taskId: task.id, thinking: scenario.override },
      { thinkingLevel: scenario.context },
    );
    assert.equal(started.isError, undefined, text(started));
    const runId = lastRun(dir, task).id;
    await waitUntil(() => lastRun(dir, task).endedAt !== null, `执行 ${runId} 结束`);
    await waitUntil(() => processesOf(runId).length === 0, `执行 ${runId} 的进程退出`);
    assert.equal(lastRun(dir, task).failure, null);
    const { args } = JSON.parse(readFileSync(join(outside, "pi.jsonl"), "utf8").split("\n")[0]);
    assert.equal(args.includes("--thinking"), scenario.expected !== null);
    if (scenario.expected !== null) assert.equal(args[args.indexOf("--thinking") + 1], scenario.expected);
    assert.equal(process.env.PI_REASONING_LEVEL, "low");
    await waitUntil(() => bridge.messages.length === 1, "结束消息仍待确认");
    await bridge.fire("session_shutdown");
    await bridge.fire("session_compact", { reason: "manual" });
    await bridge.fire("agent_settled", { aborted: true });
    assert.equal(bridge.messages.length, 1);
  });
});

test("命令拒绝时原样转交", async (t) => {
  const { dir, bridge } = await bridged(t, () => ({}));
  const { created, problems } = createTask(dir, { title: "还没确认", slug: "draft", verification: "self", priority: "P2", parent: null, dependsOn: [] });
  assert.deepEqual(problems, []);
  const id = created.id;
  const refused = knit(dir, "run", "start", id);
  assert.notEqual(refused.code, 0);

  const started = await bridge.tool("knit_run", { action: "start", taskId: id });
  assert.equal(started.isError, true);
  assert.equal(text(started), refused.stderr.trimEnd());
  const rejected = await shell(bridge, dir, `knit run start ${id}`, "bad-start");
  assert.notEqual(rejected.result.status, 0);
  assert.equal(await rejected.finish(), undefined);
  const skipped = await shell(bridge, dir, `true || knit run start ${id}`, "skip-start");
  assert.equal(skipped.result.status, 0);
  assert.equal(await skipped.finish(), undefined);
  assert.deepEqual(bridge.messages, []);

  const status = await bridge.tool("knit_run", { action: "status", taskId: "" });
  assert.equal(status.isError, true);
  assert.equal(text(status), "knit_run 的 status 要有 taskId");
  assert.equal(bridge.definitions.find((tool) => tool.name === "knit_run").parameters.properties.runId.type, "string");
  const cancelled = await bridge.tool("knit_run", { action: "cancel", taskId: id, runId: "r-missing" });
  assert.equal(cancelled.isError, true);
  assert.equal(text(cancelled), `任务 ${id} 没有正在跑的执行 r-missing`);
});

const pgrep = (pattern) => spawnSync("pgrep", ["-f", pattern], { encoding: "utf8" }).stdout.split("\n").filter(Boolean);
/** 桥接为这个任务启动的 `knit run wait`。别的测试文件同时在跑，所以按任务 id 找。 */
const waitersOf = (task) => pgrep(`run wait ${task.id}`);

/**
 * 加载了桥接的临时仓库，初始化生成的文件已经提交，里面有一个已经确认的任务；
 * 执行者是假 Pi，照 `script(outside)` 做事，`outside` 是项目外面的一个临时目录。
 * 桥接运行的 knit 继承这里设的环境变量，测试结束时改回去。
 */
async function notificationBridge(t, script) {
  const { dir, bridge, outside } = await bridged(t, script, {
    symlink: true,
    withWidget: true,
    withUsage: true,
    onMessage: (message, options) => {
      const run = scanTasks(dir).flatMap((task) => task.record?.runs ?? []).find((run) => message.content.includes(run.id));
      assert.ok(run, "通知指向实际执行记录");
      assert.notEqual(run.endedAt, null, "发送通知时终态已经入账");
      assert.doesNotMatch(message.content, /^正在跑:/m);
      assert.deepEqual(options, steer);
      assert.equal(typeof message.details.notificationId, "string");
      assert.ok(message.details.notificationId.length > 0);
    },
  });
  return { dir, bridge, outside, task: readyTask(dir) };
}

function statusText(dir, task) {
  const context = buildSessionContext(dir, task.id);
  assert.equal(context.kind, "context");
  return statusLines(context.task.status).join("\n");
}

const implementationBody = (task, run, evidence = null) => [
  `任务：加问候语（${task.id}）`, `实现（pi，${run.id}）：正常结束`, ...(evidence ? [`依据：${evidence}`] : []),
  `主会话下一步：派发审查环节（knit_run action=start taskId=${task.id}）`, `报告：${RUNS_DIR}/${run.id}/report.md`,
].join("\n");

/** 等这次执行在记录里结束，并且它的后台进程和假 Pi 都退出。 */
async function ended(dir, task) {
  await waitUntil(() => lastRun(dir, task).endedAt !== null, "执行结束");
  await waitUntil(() => pgrep(lastRun(dir, task).id).length === 0, "执行的进程退出");
}

test("桥接派发透传模型、思考等级、多行指令与 fresh，立即返回并在结束时通知一次", async (t) => {
  const evidence = "node --test → 共 3 项，2 项通过，0 项失败，1 项跳过";
  const { dir, bridge, outside, task } = await notificationBridge(t, (outside) => ({ waitFor: join(outside, "go"), nativeSession: true, usage,
    writes: [{ path: "src/a.ts", content: "export const a = 1;\n" }], texts: ["| 验证命令 | 最终结果 |\n| --- | --- |\n| `node --test` | **共 3 项，2 项通过，0 项失败，1 项跳过** |"] }));
  const other = await bridge.openSession();
  const workflow = join(dir, ".knit/workflow.yaml");
  writeFileSync(workflow, readFileSync(workflow, "utf8").replace("model: fake/model\n", ""));
  process.env.PI_REASONING_LEVEL = "low";
  const instruction = "--修订第一项\n保留引号 ' 和空格";
  const { description, parameters: schema } = bridge.definitions.find((tool) => tool.name === "knit_run");
  assert.ok(description.includes(hint));
  assert.equal(schema.properties.instruction.type, "string");
  assert.equal(schema.properties.stage.type, "string");
  assert.ok(!schema.required.includes("stage"));
  assert.equal(schema.properties.step.type, "boolean");
  assert.equal(schema.properties.fresh.type, "boolean");
  const started = await bridge.tool("knit_run", { action: "start", step: true, taskId: task.id, instruction, fresh: true },
    { model: { provider: "p", id: "m" }, thinkingLevel: "high" });
  assert.equal(started.isError, undefined, text(started));
  const run = lastRun(dir, task);
  try {
    assert.equal(text(started), `已派发 加问候语（${task.id}）：实现（${run.id}）\n${worktreeLine(dir, task)}会话记录：${RUNS_DIR}/${run.id}/session/\n${hint}`);
    assert.equal(run.endedAt, null);
    assert.equal(bridge.widgets.length, 1);
    assertWidgetMounted(bridge.widgets[0]);
    assert.deepEqual(bridge.widgetRender(), widgetLines(`Knit: 执行中 ${task.id} 实现 · <1m`));
    assert.deepEqual(bridge.messages, []);
  } finally {
    writeFileSync(join(outside, "go"), "");
  }
  await ended(dir, task);
  assert.equal(lastRun(dir, task).failure, null);
  const [{ args }, ...events] = readFileSync(join(outside, "pi.jsonl"), "utf8").trimEnd().split("\n").map(JSON.parse);
  for (const [option, expected] of [["--provider", "p"], ["--model", "m"], ["--thinking", "high"]]) {
    assert.ok(args.includes(option));
    assert.equal(args[args.indexOf(option) + 1], expected);
  }
  assert.ok(events.some((event) => event.message?.includes(`<main-instruction>\n${instruction}\n</main-instruction>`)));
  assert.match(readFileSync(join(dir, RUNS_DIR, run.id, "worker.log"), "utf8"), /新会话（指定了 --fresh）/);
  assert.deepEqual([process.env.PI_PROVIDER, process.env.PI_MODEL, process.env.PI_REASONING_LEVEL], [undefined, undefined, "low"]);
  const status = await bridge.tool("knit_run", { action: "status", taskId: task.id });
  assert.equal(status.isError, undefined, text(status));
  assert.equal(text(status), knit(dir, "run", "status", task.id).stdout.trimEnd());
  await waitUntil(() => bridge.messages.length > 0, "执行结束通知");
  assert.deepEqual(bridge.messages, [
    {
      message: {
        customType: "knit.run-ended",
        content: implementationBody(task, run, evidence),
        details: { taskId: task.id, notificationId: bridge.messages[0].message.details.notificationId },
        display: true,
      },
      options: steer,
    },
  ]);
  assert.equal(knit(dir, "run", "wait", task.id).stdout.trimEnd(), text(status));
  assert.match(text(status), /^上一次: 实现/m);
  assert.doesNotMatch(text(status), /依据：|\[KNIT WAKE\]/);
  await waitUntil(() => waitersOf(task).length === 0, "knit run wait 退出");
  assert.equal(bridge.messages.length, 1);
  assert.deepEqual(other.messages, []);
  assert.deepEqual(bridge.widgets.at(-1), ["knit", undefined]);
  const original = bridge.messages[0];
  await bridge.fire("agent_settled", { aborted: false });
  assert.equal(bridge.messages.length, 1);
  await bridge.fire("agent_settled", { aborted: true });
  await bridge.fire("session_compact", { reason: "manual" });
  assert.deepEqual(bridge.messages, [original, original]);
  const charged = bridge.entries.filter((entry) => entry.type === "usage");
  assert.equal(charged.length, 1);
  assert.deepEqual(charged[0].usage, usage);
  assert.deepEqual([charged[0].kind, charged[0].provider, charged[0].model, charged[0].note], ["knit", "p", "m", `${task.id} implement ${run.id}`]);
  assert.equal(other.entries.filter((entry) => entry.type === "usage").length, 0);
  await bridge.fire("message_end", { message: { role: "custom", ...original.message } });
  await bridge.fire("agent_settled", { aborted: true });
  assert.equal(bridge.messages.length, 2);
});

test("连续返工只发一次唤醒，汇总四个环节并按运行登记用量", async (t) => {
  const { dir, bridge, outside, task } = await notificationBridge(t, () => ({}));
  const script = join(outside, "script.json");
  [null, "changes_requested", null, "pass"].forEach((verdict, index) => {
    writeFileSync(index ? `${script}.${index}` : script, JSON.stringify({ nativeSession: true, usage,
      commands: index === 3 ? [] : [["cp", `${script}.${index + 1}`, script]],
      texts: [verdict ? `报告\n\`\`\`json\n${JSON.stringify({ verdict })}\n\`\`\`` : "已实现"],
    }));
  });
  const workflow = join(dir, ".knit/workflow.yaml");
  writeFileSync(workflow, readFileSync(workflow, "utf8").replace("  implement:\n", "  implement:\n    resume: true\n"));
  const started = await bridge.tool("knit_run", { action: "start", taskId: task.id, model: "other/first", thinking: "high", fresh: true, instruction: "修复边界" });
  assert.equal(started.isError, undefined, text(started));
  await waitUntil(() => bridge.messages.length === 1, "工作流停机后唤醒");
  const runs = JSON.parse(readFileSync(join(dir, task.dir, "record.json"), "utf8")).runs;
  assert.deepEqual(runs.map((r) => [r.stage, r.verdict, r.failure]), [
    ["implement", null, null], ["review", "changes_requested", null], ["implement", null, null], ["review", "pass", null],
  ]);
  const notice = bridge.messages[0].message.content;
  const waited = knit(dir, "run", "wait", task.id);
  assert.equal(waited.code, 0, waited.stderr);
  for (const output of [notice, waited.stdout]) {
    assert.match(output, /实现 → 审查\(changes_requested\) → 实现 → 审查\(pass\)/);
    assert.match(output, /close/);
    assert.ok(output.includes(`${RUNS_DIR}/${runs[3].id}/report.md`));
  }
  assert.deepEqual(bridge.entries.filter((entry) => entry.type === "usage").map((entry) => [entry.model, entry.note]),
    runs.map((run, index) => [index ? "model" : "first", `${task.id} ${run.stage} ${run.id}`]));
  const launches = readFileSync(join(outside, "pi.jsonl"), "utf8").trim().split("\n").map(JSON.parse).flatMap((event) => event.args ? [event.args] : []);
  assert.equal(launches.length, 4);
  assert.equal(launches[0][launches[0].indexOf("--thinking") + 1], "high");
  assert.ok(launches.slice(1).every((args) => !args.includes("high")));
  assert.ok(launches[2].includes("--session"), "返工使用已登记的实现会话");
  for (const [index, run] of runs.entries()) {
    const message = readFileSync(join(dir, RUNS_DIR, run.id, "message.md"), "utf8");
    assert.equal(message.includes("<main-instruction>\n修复边界\n</main-instruction>"), index === 0);
  }
});

test("两个任务同时执行，直接和嵌套 Bash 只通知发起会话", async (t) => {
  const tasks = [];
  t.after(async () => {
    await bridge.fire("session_shutdown", { reason: "reload" });
    tasks.filter((task) => lastRun(dir, task)?.endedAt === null).forEach((task) => {
      const cancelled = knit(dir, "run", "cancel", task.id);
      assert.equal(cancelled.code, 0, cancelled.stderr);
    });
    await Promise.all(tasks.filter((task) => lastRun(dir, task) !== undefined).map((task) => ended(dir, task)));
    await waitUntil(() => tasks.every((task) => waitersOf(task).length === 0), "全部 knit run wait 退出");
  });
  const { dir, bridge, outside, task } = await notificationBridge(t, (outside) => ({ waitFor: join(outside, "go") }));
  tasks.push(task, readyTask(dir));
  const other = await bridge.openSession();
  const calls = await Promise.all([
    shell(bridge, dir, `AGY_CLI_DISABLE_AUTO_UPDATE=true KNIT_AGY_BIN=fixture knit run start ${tasks[0].id} --step`, "shell-1"),
    shell(bridge, dir, `env KNIT_AGY_BIN=fixture knit run start ${tasks[1].id} --step`, "codemode/0", "codemode"),
  ]);
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: Date.now() });
  for (const call of calls.reverse()) {
    assert.equal(call.result.status, 0, call.result.stderr);
    assert.doesNotMatch(call.result.stdout, /自动通知/);
    const result = await call.finish();
    assert.equal(result.content[0].text, call.result.stdout);
    assert.equal(result.content.at(-1).text, hint);
    assert.deepEqual(result.structuredContent, {
      output: call.result.stdout,
      truncated: false,
      exit_code: 0,
      wall_time_seconds: 0.1,
    });
    if (call === calls[0]) {
      assert.equal(bridge.widgets.length, 1);
      assertWidgetMounted(bridge.widgets[0]);
      assert.deepEqual(bridge.widgetRender(), widgetLines(`Knit: 执行中 ${tasks[1].id} 实现 · <1m`));
      t.mock.timers.tick(120_000);
    }
  }
  assert.equal(bridge.widgets.length, 1);
  assert.deepEqual(bridge.widgetRender(), widgetLines(`Knit: 2 个任务执行中 · 2m（${tasks[1].id}, ${tasks[0].id}）`));
  t.mock.timers.tick(60_000);
  assert.equal(bridge.widgets.length, 1);
  assert.deepEqual(bridge.widgetRender(), widgetLines(`Knit: 2 个任务执行中 · 3m（${tasks[1].id}, ${tasks[0].id}）`));
  const beforeEnd = bridge.widgets.length;
  await waitUntil(() => tasks.every((task) => waitersOf(task).length === 1 && pgrep(lastRun(dir, task).id).length === 2), "两个执行者和两个按任务等待的进程都在跑");
  tasks.forEach((task) => {
    assert.equal(lastRun(dir, task).endedAt, null);
    assert.match(statusText(dir, task), /正在跑: 实现/);
  });
  assert.deepEqual(bridge.messages, []);

  writeFileSync(join(outside, "go"), "");
  await Promise.all(tasks.map((task) => ended(dir, task)));
  await waitUntil(() => bridge.messages.length === 2, "每个任务各收到一条通知");
  const rendersBeforeClear = bridge.widgetRenders;
  t.mock.timers.tick(60_000);
  assert.deepEqual(bridge.widgets.slice(beforeEnd), [["knit", undefined]]);
  assert.equal(bridge.widgetRender(), undefined);
  assert.equal(bridge.widgetRenders, rendersBeforeClear);
  assert.deepEqual(other.widgets, []);
  const expected = tasks.map((task) => ({
    message: {
      customType: "knit.run-ended",
      content: implementationBody(task, lastRun(dir, task)),
      details: { taskId: task.id, notificationId: bridge.messages.find(({ message }) => message.content.includes(task.id)).message.details.notificationId },
      display: true,
    },
    options: steer,
  }));
  const byContent = (first, second) => first.message.content.localeCompare(second.message.content);
  assert.deepEqual([...bridge.messages].sort(byContent), expected.sort(byContent));
  await waitUntil(() => tasks.every((task) => waitersOf(task).length === 0), "全部 knit run wait 退出");
  assert.equal(bridge.messages.length, 2);
  assert.deepEqual(other.messages, []);
  const [recorded, missing] = bridge.messages;
  assert.notEqual(recorded.message.details.notificationId, missing.message.details.notificationId);
  bridge.entries.push({ type: "custom_message", ...recorded.message });
  await bridge.fire("session_compact", { reason: "manual" });
  assert.deepEqual(bridge.messages, [recorded, missing, missing]);
  await bridge.fire("session_shutdown", { reason: "reload" });
  await bridge.fire("agent_settled", { aborted: true });
  assert.equal(bridge.messages.length, 3);
});

async function stalledBridge(t, { parallel = false, onMessage } = {}) {
  const { dir, bridge, outside } = await bridged(t, (outside) => ({ waitFor: join(outside, "release"), nativeSession: true, usage,
    texts: [parallel ? '```json\n{"verdict":"pass"}\n```' : "正常返回"] }), { withUsage: true, onMessage });
  const task = readyTask(dir);
  if (parallel) writeFileSync(join(dir, ".knit/workflow.yaml"), ["version: 1", "workflows: {feature: {stages: [review]}}", "stages:", "  review:", "    tools: [read]",
    "    executors: [{id: first, model: fake/fast}, {id: second, model: fake/slow}]", "    report: {verdict: [pass, changes_requested]}", ""].join("\n"));
  const intervals = t.mock.method(globalThis, "setInterval");
  const start = await bridge.tool("knit_run", { action: "start", taskId: task.id, step: true });
  assert.equal(start.isError, undefined, text(start));
  const release = () => writeFileSync(join(outside, "release"), "");
  const runs = JSON.parse(readFileSync(join(dir, task.dir, "record.json"))).runs;
  const check = intervals.mock.calls.find(({ arguments: args }) => args[1] === 5000).arguments[0];
  const activity = runs.map((run) => {
    const folder = join(dir, RUNS_DIR, run.id);
    const file = () => join(folder, "activity-" + readFileSync(join(folder, "current-attempt"), "utf8") + ".json");
    return { run, file, state: () => JSON.parse(readFileSync(file(), "utf8")) };
  });
  try {
    await waitUntil(() => activity.every(({ state }) => {
      try { return state().last === "input"; } catch { return false; }
    }), "真实后台 RPC 的用户输入已登记");
  } catch (error) { release(); throw error; }
  const since = Math.max(...activity.map(({ state }) => state().since));
  let now = since;
  const clock = t.mock.method(Date, "now", () => now);
  return { dir, bridge, task, activity, since, checkAt: (elapsed) => { now = since + elapsed; check(); },
    finish: () => { clock.mock.restore(); release(); } };
}

test("后台 Pi 并行成员各自计时，压缩仅补发仍有效的提醒，恢复后可再提醒", async (t) => {
  const { dir, bridge, task, activity, since, checkAt, finish } = await stalledBridge(t, { parallel: true });
  try {
    const [busy, quiet] = activity;
    const progress = (item, elapsed) => writeFileSync(item.file(), JSON.stringify({ since: since + elapsed, last: "result" }));
    const offset = quiet.state().since - since;
    checkAt(318_800);
    progress(busy, 500_000);
    checkAt(599_999 + offset);
    assert.deepEqual(bridge.messages, []);
    checkAt(600_000 + offset);
    const sent = bridge.messages[0];
    assert.deepEqual(sent.options, steer);
    assert.equal(sent.message.customType, "knit.run-stalled");
    assert.ok(sent.message.content.includes(quiet.run.id));
    assert.ok(!sent.message.content.includes(busy.run.id));
    assert.match(sent.message.content, /600 秒.*用户输入/);
    assert.doesNotMatch(sent.message.content, /HTTP|地区/);
    await bridge.fire("session_compact", { reason: "threshold" });
    assert.equal(bridge.messages.length, 1);
    await bridge.fire("agent_settled", { aborted: false });
    await bridge.fire("session_compact", { reason: "manual" });
    assert.deepEqual(bridge.messages, [sent, sent]);
    progress(quiet, 620_000);
    progress(busy, 1_000_000);
    checkAt(1_219_999);
    assert.equal(bridge.messages.length, 2);
    checkAt(1_220_000);
    assert.equal(bridge.messages.length, 3);
    assert.notEqual(bridge.messages[2].message.details.notificationId, sent.message.details.notificationId);
    progress(quiet, 1_221_000);
    await bridge.fire("agent_settled", { aborted: true });
    assert.equal(bridge.messages.length, 3, "恢复后的旧停滞不补发");
    assert.equal(waitersOf(task).length, 1);
    assert.equal(lastRun(dir, task).endedAt, null);
  } finally { finish(); }
  await waitUntil(() => bridge.messages.some(({ message }) => message.customType === "knit.run-ended"), "整批审查结束通知");
  checkAt(2_200_000);
  assert.equal(bridge.messages.length, 4);
  assert.equal(bridge.entries.filter((entry) => entry.type === "usage").length, 2);
});

test("取消未决时不抢发，取消失败后恢复提醒，成功后不补发", async (t) => {
  const { dir, bridge, task, checkAt, finish } = await stalledBridge(t);
  try {
    const event = { toolName: "bash", toolCallId: "cancel", input: { command: "knit run cancel " + task.id } };
    await bridge.fire("tool_call", event);
    checkAt(700_000);
    assert.deepEqual(bridge.messages, []);
    await bridge.fire("tool_result", { ...event, content: [], isError: true });
    checkAt(705_000);
    assert.equal(bridge.messages.length, 1);
    const cancel = await bridge.tool("knit_run", { action: "cancel", taskId: task.id });
    assert.equal(cancel.isError, undefined, text(cancel));
    await bridge.fire("session_compact", { reason: "manual" });
    checkAt(2_161_000);
    assert.equal(bridge.messages.length, 1);
    assert.equal(lastRun(dir, task).failure, "已取消");
    await waitUntil(() => !waitersOf(task).length, "取消清除等待进程");
  } finally { finish(); }
});

test("活动文件读取和中途消息投递异常不吞掉原结束通知", async (t) => {
  let rejected = 0;
  const { bridge, activity, checkAt, finish } = await stalledBridge(t, { onMessage(message) {
    if (message.customType === "knit.run-stalled") { rejected++; throw new Error("模拟提醒投递异常"); }
  } });
  try {
    const file = activity[0].file();
    const data = readFileSync(file);
    writeFileSync(file, "{");
    checkAt(700_000);
    assert.equal(rejected, 0);
    writeFileSync(file, data);
    checkAt(705_000);
    assert.equal(rejected, 1);
    assert.deepEqual(bridge.messages, []);
  } finally { finish(); }
  await waitUntil(() => bridge.messages.length === 1, "原等待正常返回");
  assert.equal(bridge.messages[0].message.customType, "knit.run-ended");
  assert.equal(bridge.entries.filter((entry) => entry.type === "usage").length, 1);
});

test("连续推进进入审查后只核对当前成员，旧批次回调和已入账中途消息不再唤醒", async (t) => {
  const { dir, bridge, outside } = await bridged(t, (outside) => ({ nativeSession: true, usage,
    commands: [["cp", join(outside, "review.json"), join(outside, "script.json")]], texts: ["已实现"] }), { withUsage: true });
  const task = readyTask(dir);
  const gate = join(outside, "release");
  writeFileSync(join(outside, "review.json"), JSON.stringify({ waitFor: gate, nativeSession: true, usage, texts: ['```json\n{"verdict":"pass"}\n```'] }));
  const intervals = t.mock.method(globalThis, "setInterval");
  const start = await bridge.tool("knit_run", { action: "start", taskId: task.id });
  assert.equal(start.isError, undefined, text(start));
  const runs = () => JSON.parse(readFileSync(join(dir, task.dir, "record.json"))).runs;
  const check = intervals.mock.calls.find(({ arguments: args }) => args[1] === 5000).arguments[0];
  try {
    await waitUntil(() => runs()[1] && existsSync(join(dir, RUNS_DIR, runs()[1].id, "current-attempt")) &&
      readFileSync(join(outside, "pi.jsonl"), "utf8").split("\n").filter((line) => line.startsWith('{"message"')).length === 2, "进入审查");
    const [first, second] = runs();
    assert.equal(first.stage, "implement");
    assert.equal(second.stage, "review");
    const folder = join(dir, RUNS_DIR, second.id);
    await waitUntil(() => {
      const attempt = readFileSync(join(folder, "current-attempt"), "utf8");
      const file = join(folder, `activity-${attempt}.json`);
      return existsSync(file) && JSON.parse(readFileSync(file, "utf8")).last === "input";
    }, "审查成员已登记本次输入");
    const future = Date.now() + 700_000;
    const clock = t.mock.method(Date, "now", () => future);
    check();
    const [{ message }] = bridge.messages;
    assert.ok(message.content.includes(second.id));
    assert.ok(!message.content.includes(first.id));
    bridge.switchBranch([...bridge.entries, { ...message, type: "custom_message" }]);
    await bridge.fire("session_compact", { reason: "manual" });
    assert.equal(bridge.messages.length, 1);
    clock.mock.restore();
  } finally { writeFileSync(gate, ""); }
  await waitUntil(() => bridge.messages.length === 2, "连续推进结束");
  check();
  assert.deepEqual(bridge.messages.map(({ message }) => message.customType), ["knit.run-stalled", "knit.run-ended"]);
  assert.deepEqual(bridge.entries.filter((e) => e.type === "usage").map((e) => e.note), runs().map((r) => task.id + " " + r.stage + " " + r.id));
});

test("并行审查结束后通知一次，裁决用 stage 指定实现环节", async (t) => {
  const { dir, bridge, outside, task } = await notificationBridge(t, () => ({ nativeSession: true, usage, texts: ['```json\n{"verdict":"pass"}\n```'] }));
  const gate = join(outside, "release");
  writeFileSync(join(outside, "slow.json"), JSON.stringify({ waitFor: gate, nativeSession: true, usage, texts: ['```json\n{"verdict":"changes_requested"}\n```'] }));
  const launcher = join(outside, "pi");
  writeFileSync(launcher, `#!/bin/sh\nfor arg do\n  if [ "$arg" = slow ]; then export KNIT_FAKE_PI="$(dirname "$0")/slow.json"; fi\ndone\nexec "${FAKE_PI}" "$@"\n`, { mode: 0o755 });
  process.env.KNIT_PI_BIN = launcher;
  writeFileSync(join(dir, ".knit/workflow.yaml"), ["version: 1", "workflows: {feature: {stages: [review, implement]}}", "stages:", "  review:", "    tools: [read]",
    "    executors: [{id: first, model: fake/fast}, {id: second, model: fake/slow}]",
    "    report: {verdict: [pass, changes_requested]}", "  implement:", "    model: fake/fast", "    tools: [read, write]", ""].join("\n"));
  const runs = () => JSON.parse(readFileSync(join(dir, task.dir, "record.json"), "utf8")).runs;
  const started = await bridge.tool("knit_run", { action: "start", taskId: task.id });
  assert.equal(started.isError, undefined, text(started));
  try {
    await waitUntil(() => runs()[0].endedAt !== null, "第一名已入账");
    assert.equal(runs()[1].endedAt, null);
    await sleep(1500); // 跨过 wait 的一次轮询。
    assert.deepEqual(bridge.messages, []);
  } finally {
    writeFileSync(gate, "");
  }
  await waitUntil(() => bridge.messages.length > 0, "批次结束通知");
  const [notice] = bridge.messages;
  assert.equal(notice.message.customType, "knit.run-ended");
  assert.deepEqual(runs().map((run) => run.verdict), ["pass", "changes_requested"]);
  const [first, second] = runs();
  const charges = bridge.entries.filter((entry) => entry.type === "usage");
  assert.deepEqual(charges.map((entry) => [entry.model, entry.note, entry.usage]), [
    ["fast", `${task.id} review ${first.id}`, usage], ["slow", `${task.id} review ${second.id}`, usage],
  ]);
  assert.deepEqual(notice.message.content.split("\n"), [
    `任务：加问候语（${task.id}）`, "review：整批已结束（2 位执行者）",
    `主会话下一步：核对各成员的结论和报告并裁决分歧，再用 knit_run action=start taskId=${task.id} 派发，在 instruction 中填写裁决，可用 stage 指定环节。`,
    `first（pi，${first.id}）：审查通过`, `报告：${RUNS_DIR}/${first.id}/report.md`,
    `second（pi，${second.id}）：要求修改（changes_requested）`, `报告：${RUNS_DIR}/${second.id}/report.md`,
  ]);
  await waitUntil(() => waitersOf(task).length === 0, "批次等待退出");
  assert.equal(bridge.messages.length, 1);
  const adjudicated = await bridge.tool("knit_run", { action: "start", taskId: task.id, stage: "implement", instruction: "按审查意见修改" });
  assert.equal(adjudicated.isError, undefined, text(adjudicated));
  await ended(dir, task);
  assert.equal(runs().at(-1).stage, "implement");
  assert.equal(runs().at(-1).failure, null);
  await waitUntil(() => bridge.messages.length === 2, "裁决后的执行结束通知");
});

test("并发时嵌套 bash 取消一批后仍显示另一批，knit_run 取消最后一批后清除", async (t) => {
  const { dir, bridge, outside, task } = await notificationBridge(t, (outside) => ({ waitFor: join(outside, "release"), nativeSession: true }));
  const other = readyTask(dir);
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: Date.now() });
  try {
    for (const active of [task, other]) {
      const started = await bridge.tool("knit_run", { action: "start", taskId: active.id });
      assert.equal(started.isError, undefined, text(started));
      const runId = lastRun(dir, active).id;
      await waitUntil(() => waitersOf(active).length === 1 && processesOf(runId).length >= 2, "桥接与假 Pi 都已启动");
    }
    const chargedRun = lastRun(dir, task);
    const session = join(dir, RUNS_DIR, chargedRun.id, "session/fake.jsonl");
    await waitUntil(() => existsSync(session), "执行者已创建原生会话");
    appendFileSync(session, JSON.stringify({ type: "message", message: { role: "assistant", provider: "fake", model: "model", usage } }) + "\n");
    const beforeCancel = bridge.widgets.length;
    const cancel = await shell(bridge, dir, `env FLAG=yes knit run cancel ${task.id}`, "code/1", "code");
    assert.equal(cancel.result.status, 0, cancel.result.stderr);
    await waitUntil(() => waitersOf(task).length === 0, "整批取消后等待进程先退出");
    assert.deepEqual(bridge.messages, []);
    assert.equal(await cancel.finish(), undefined);
    assert.equal(bridge.widgets.length, beforeCancel);
    assert.deepEqual(bridge.widgetRender(), widgetLines(`Knit: 执行中 ${other.id} 实现 · <1m`));

    const cancelled = await bridge.tool("knit_run", { action: "cancel", taskId: other.id });
    assert.equal(cancelled.isError, undefined, text(cancelled));
    assert.equal(text(cancelled).split("\n")[0], `已取消 加问候语（${other.id}）的执行 ${lastRun(dir, other).id}`);
    const afterCancel = bridge.widgets.length;
    const rendersAfterCancel = bridge.widgetRenders;
    assert.deepEqual(bridge.widgets.at(-1), ["knit", undefined]);
    assert.equal(bridge.widgetRender(), undefined);
    t.mock.timers.tick(60_000);
    assert.equal(bridge.widgets.length, afterCancel);
    assert.equal(bridge.widgetRenders, rendersAfterCancel);
  } finally {
    writeFileSync(join(outside, "release"), "");
    await Promise.all([task, other].filter((active) => lastRun(dir, active)).map((active) => ended(dir, active)));
  }
  assert.deepEqual([task, other].map((active) => lastRun(dir, active).failure), ["已取消", "已取消"]);
  const charges = bridge.entries.filter((entry) => entry.type === "usage");
  assert.deepEqual(charges.map((entry) => [entry.note, entry.usage]), [[`${task.id} implement ${lastRun(dir, task).id}`, usage]]);
  await waitUntil(() => waitersOf(other).length === 0, "取消后 knit run wait 退出");
  assert.deepEqual(bridge.messages, []);
});

test("Shell 派发先于等待完成，单成员取消随整批报告通知", async (t) => {
  const { dir, bridge, outside, task } = await notificationBridge(t, (outside) => ({ waitFor: join(outside, "release"), texts: ['```json\n{"verdict":"pass"}\n```'] }));
  writeFileSync(join(dir, ".knit/workflow.yaml"), ["version: 1", "workflows: {feature: {stages: [review]}}", "stages:", "  review:", "    tools: [read]",
    "    executors: [{id: first, model: fake/fast}, {id: second, model: fake/slow}]", "    report: {verdict: [pass, changes_requested]}", ""].join("\n"));
  const runs = () => JSON.parse(readFileSync(join(dir, task.dir, "record.json"))).runs;
  const start = await shell(bridge, dir, `knit run start ${task.id}`, "start");
  assert.equal(start.result.status, 0, start.result.stderr);
  try {
    const cancel = await shell(bridge, dir, `knit run cancel ${task.id} --run=${runs()[0].id}`, "cancel");
    assert.equal(cancel.result.status, 0, cancel.result.stderr);
    assert.equal(await cancel.finish(), undefined);
    assert.equal(runs()[1].endedAt, null);
  } finally {
    writeFileSync(join(outside, "release"), "");
  }
  await ended(dir, task);
  assert.deepEqual(bridge.messages, []);
  await start.finish();
  await waitUntil(() => bridge.messages.length === 1, "已完成的批次立即通知");
  const notice = bridge.messages[0].message;
  const [first, second] = runs();
  assert.ok(notice.content.includes(`first（pi，${first.id}）：执行失败。已取消\n日志：${RUNS_DIR}/${first.id}/worker.log`));
  assert.ok(notice.content.includes(`second（pi，${second.id}）：审查通过\n报告：${RUNS_DIR}/${second.id}/report.md`));
  assert.ok(!notice.content.includes(`${first.id}/report.md`));
});

test("宿主缺少 setWidget 时仍可派发，worker 意外退出时通知原会话结算", async (t) => {
  const { bridge, dir, outside } = await bridged(t, (outside) => ({ waitFor: join(outside, "go") }));
  const task = readyTask(dir);
  const started = await bridge.tool("knit_run", { action: "start", taskId: task.id }, { ui: { setStatus: assert.fail } });
  assert.equal(started.isError, undefined, text(started));
  const run = lastRun(dir, task);
  const { pid } = JSON.parse(readFileSync(join(dir, RUNS_DIR, run.id, "worker.json")));
  try {
    process.kill(pid, "SIGKILL");
    await waitUntil(() => bridge.messages.length === 1, "worker 消失后返回状态");
    assert.deepEqual(bridge.messages[0].message.content.split("\n"), [
      `任务：加问候语（${task.id}）`, `实现（pi，${run.id}）：执行进程已退出，尚未结算`,
      `主会话下一步：核对进程诊断后运行 knit run cancel ${task.id} 结算。`, `日志：${RUNS_DIR}/${run.id}/worker.log`,
    ]);
    assert.equal(lastRun(dir, task).endedAt, null);
  } finally {
    writeFileSync(join(outside, "go"), "");
    assert.equal(knit(dir, "run", "cancel", task.id).code, 0);
    await ended(dir, task);
  }
});

test("单次审查依据来自本轮报告，报告缺失时仍能核对结论", async (t) => {
  const sample = readFileSync(new URL("./fixtures/pi-notice/report.md", import.meta.url), "utf8");
  const { dir, bridge, task } = await notificationBridge(t, () => ({ texts: [sample] }));
  writeFileSync(join(dir, ".knit/workflow.yaml"), "version: 1\nmodel: fake/review\nworkflows: {feature: {stages: [review]}}\nstages:\n  review:\n    name: 审查\n    report: {verdict: [pass]}\n");
  const started = await bridge.tool("knit_run", { action: "start", taskId: task.id });
  assert.equal(started.isError, undefined, text(started));
  await waitUntil(() => bridge.messages.length === 1, "单次审查结束");
  const run = lastRun(dir, task);
  const result = [`任务：加问候语（${task.id}）`, `审查（pi，${run.id}）：审查通过`];
  const next = `主会话下一步：核对之后运行 knit_task action=close taskId=${task.id} result=<总结>`;
  const report = `${RUNS_DIR}/${run.id}/report.md`;
  assert.deepEqual(bridge.messages[0].message.content.split("\n"), [
    ...result, "依据：node --test → tests 2 / pass 2 / fail 0，退出码 0，符合要求。",
    "留意：仅验收了临时 Git 仓库。 · 还需核对生产配置。", next, `报告：${report}`,
  ]);
  await ended(dir, task);
  const { status } = buildSessionContext(dir, task.id).task;
  writeFileSync(join(dir, report), '## Attention\n- 无\n\n```json\n{"verdict":"pass"}\n```');
  assert.deepEqual(await piNoticeLines(dir, status), [...result, next, `报告：${report}`]);
  rmSync(join(dir, report));
  assert.deepEqual(await piNoticeLines(dir, status), [...result, next, `日志：${RUNS_DIR}/${run.id}/worker.log`]);
  rmSync(join(dir, RUNS_DIR, run.id, "worker.log"));
  assert.deepEqual(await piNoticeLines(dir, buildSessionContext(dir, task.id).task.status), [...result, next, `查询：knit run status ${task.id}`]);
});

test("执行失败只报告登记的原因，找不到报告时给出诊断日志", async (t) => {
  const { dir, bridge, task } = await notificationBridge(t, () => ({ modelError: "service unavailable" }));
  const started = await bridge.tool("knit_run", { action: "start", taskId: task.id });
  assert.equal(started.isError, undefined, text(started));
  await waitUntil(() => bridge.messages.length === 1, "收到失败记录");
  const run = lastRun(dir, task);
  assert.deepEqual(bridge.widgets.at(-1), ["knit", undefined]);
  assert.equal(run.failure, "执行者出错：service unavailable");
  assert.deepEqual(bridge.messages[0].message.content.split("\n"), [
    `任务：加问候语（${task.id}）`, `实现（pi，${run.id}）：执行失败。${run.failure}`,
    `主会话下一步：核对失败原因后，派发实现环节（knit_run action=start taskId=${task.id}）`, `日志：${RUNS_DIR}/${run.id}/worker.log`,
  ]);
  await ended(dir, task);
});

test("等待报错沿用派发回执和原始错误，可按 ID 查询而不宣告执行失败", async (t) => {
  const { dir, bridge, outside } = await bridged(t, () => ({}));
  const task = readyTask(dir);
  const start = await shell(bridge, dir, `knit run start ${task.id} --step`, "start");
  assert.equal(start.result.status, 0, start.result.stderr);
  await ended(dir, task);
  const dispatch = lastRun(dir, task);
  const original = join(dir, task.dir);
  const moved = join(outside, "task");
  renameSync(original, moved);
  try {
    await start.finish();
    await waitUntil(() => bridge.messages.length === 1, "等待命令返回找不到任务的错误");
    assert.deepEqual(bridge.messages[0].message.content.split("\n"), [
      `任务：加问候语（${task.id}）`, `实现（${dispatch.id}）：尚未收到执行结果。`, `主会话下一步：运行 knit run status ${task.id} 核对任务状态。`,
      `等待命令报错：没有任务 ${task.id}；用 knit task list 查看现有任务`,
    ]);
  } finally {
    renameSync(moved, original);
  }
  assert.equal(lastRun(dir, task).failure, null);
});

test("会话关闭停止等待和计时，重开时从已选任务上下文恢复实际时长", async (t) => {
  const { dir, bridge, outside, task } = await notificationBridge(t, (outside) => ({ waitFor: join(outside, "go") }));

  await bridge.tool("knit_task", { action: "use", taskId: task.id });
  const intervals = t.mock.method(globalThis, "setInterval");
  const cleared = t.mock.method(globalThis, "clearInterval");
  const started = await bridge.tool("knit_run", { action: "start", step: true, taskId: task.id });
  assert.equal(started.isError, undefined, text(started));
  await waitUntil(() => waitersOf(task).length === 1 && statusText(dir, task).includes("正在跑:"), "桥接等待执行中的任务");
  assert.deepEqual(intervals.mock.calls.map((call) => call.arguments[1]), [5000, 80, 15_000]);
  assert.deepEqual(intervals.mock.calls.map((call) => call.result.hasRef()), [false, false, false]);
  await bridge.fire("session_shutdown", { reason: "reload" });
  assert.deepEqual(bridge.widgets.at(-1), ["knit", undefined]);
  assert.equal(bridge.widgetRender(), undefined);
  const clearedTimers = cleared.mock.calls.map((call) => call.arguments[0]);
  for (const call of intervals.mock.calls) assert.ok(clearedTimers.includes(call.result));
  intervals.mock.calls[0].arguments[0]();
  assert.deepEqual(bridge.messages, []);
  const afterClose = bridge.widgets.length;
  const rendersAfterClose = bridge.widgetRenders;
  intervals.mock.restore();
  cleared.mock.restore();
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: Date.parse(lastRun(dir, task).startedAt) });
  t.mock.timers.tick(180_000);
  assert.equal(bridge.widgets.length, afterClose);
  assert.equal(bridge.widgetRenders, rendersAfterClose);
  await waitUntil(() => waitersOf(task).length === 0, "重载后 knit run wait 退出");
  assert.equal(lastRun(dir, task).endedAt, null);
  await bridge.reload();
  await bridge.fire("before_agent_start", {});
  assertWidgetMounted(bridge.widgets.at(-1));
  assert.deepEqual(bridge.widgetRender(), widgetLines(`Knit: 执行中 ${task.id} 实现 · 3m`));
  const mountedCount = bridge.widgets.length;
  t.mock.timers.tick(80);
  assert.deepEqual(bridge.widgetRender(), widgetLines(`Knit: 执行中 ${task.id} 实现 · 3m`, "⠙"));
  t.mock.timers.tick(60_000 - 80);
  assert.equal(bridge.widgets.length, mountedCount);
  assert.deepEqual(bridge.widgetRender(), widgetLines(`Knit: 执行中 ${task.id} 实现 · 4m`));
  writeFileSync(join(outside, "go"), "");
  await ended(dir, task);
  await bridge.fire("turn_end", { toolResults: [{}] });
  assert.deepEqual(bridge.widgets.at(-1), ["knit", undefined]);
  assert.equal(bridge.widgetRender(), undefined);
  const afterEnd = bridge.widgets.length;
  const rendersAfterEnd = bridge.widgetRenders;
  t.mock.timers.tick(60_000);
  assert.equal(bridge.widgets.length, afterEnd);
  assert.equal(bridge.widgetRenders, rendersAfterEnd);
  assert.equal(lastRun(dir, task).failure, null);
  assert.deepEqual(bridge.messages, []);
  assert.deepEqual(waitersOf(task), []);
});

test("复合 bash 在环节切换间隙取消连续推进时识别回执、停止等待并登记前置用量", async (t) => {
  const { dir, bridge, outside, task } = await notificationBridge(t, (outside) => ({ waitFor: join(outside, "go"), nativeSession: true, usage }));
  const started = await bridge.tool("knit_run", { action: "start", taskId: task.id });
  assert.equal(started.isError, undefined, text(started));
  const first = lastRun(dir, task);
  const { pid } = JSON.parse(readFileSync(join(dir, RUNS_DIR, first.id, "coordinator.json"), "utf8"));
  process.kill(pid, "SIGSTOP");
  try {
    writeFileSync(join(outside, "go"), "");
    await waitUntil(() => lastRun(dir, task).endedAt !== null, "首轮执行结束");
    await waitUntil(() => waitersOf(task).length === 1, "切换间隙仍在等待");
    const cancel = await shell(bridge, dir, `knit run cancel ${task.id} && true`, "gap-cancel");
    assert.equal(cancel.result.status, 0, cancel.result.stderr);
    assert.match(cancel.result.stdout, new RegExp(`已停止 加问候语（${task.id}）的连续推进`));
    await cancel.finish();
    await waitUntil(() => waitersOf(task).length === 0, "取消连续推进后停止等待");
    assert.deepEqual(bridge.widgets.at(-1), ["knit", undefined]);
    assert.deepEqual(bridge.messages, []);
    assert.deepEqual(bridge.entries.filter((entry) => entry.type === "usage").map((entry) => [entry.note, entry.usage]), [
      [`${task.id} implement ${first.id}`, usage],
    ]);
  } finally {
    try { process.kill(pid, "SIGKILL"); } catch {}
  }
});
