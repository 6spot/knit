import { taskRunLockHeld, withTaskRunLock } from "../dist/application/run-lock.js";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import fs, { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { basename, dirname, join, relative } from "node:path";
import { test } from "node:test";
import { RUNS_DIR } from "../dist/contracts/task.js";
import { procStartTicks } from "../dist/infrastructure/process.js";
import { loadConfig } from "../dist/application/project-config.js";
import { startRun, waitRun } from "../dist/application/run-control.js";
import { finishRun } from "../dist/application/run-finish.js";
import { prepareRun } from "../dist/application/run-prepare.js";
import { cancelTask, closeTask, previewCancelTask, readyTask } from "../dist/application/task-lifecycle.js";
import { deliverTask } from "../dist/application/delivery.js";
import { archiveTask, createTask, findArchivedTasks, findTask, readTask, saveTask, scanTasks, taskCommit } from "../dist/application/task-store.js";
import { currentStatus, parseTaskDocument, renderTaskDocument, renderTaskRecord, requirementDigest } from "../dist/domain/task.js";
import { parseWorkflow } from "../dist/domain/workflow.js";
import { knit, project } from "./helpers/cli.mjs";
import { git, gitProject } from "./helpers/git.mjs";
import { agents, doneTask, runProject, worktreeOf, writeArchiveHistory } from "./helpers/run.mjs";

const now = new Date();
const TODAY = [now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, "0")).join("-");

const taskDirs = (dir) => (existsSync(join(dir, ".knit/tasks")) ? readdirSync(join(dir, ".knit/tasks")).sort() : []);
const readCreated = (dir, file) => parseTaskDocument(readFileSync(join(dir, file), "utf8")).document;

const defaults = { title: "任务", slug: "task", verification: "self", priority: "P2", parent: null, dependsOn: [] };
function draft(root, options = {}) {
  const result = createTask(root, { ...defaults, ...options });
  assert.deepEqual(result.problems, []);
  const dir = dirname(result.created.file);
  return { id: result.created.id, dir, file: join(root, result.created.file), record: join(root, dir, "record.json") };
}

test("两个进程并发创建同名任务时分别占用目录", async (t) => {
  const root = project(t);
  const create = () => promisify(execFile)(process.execPath, ["--input-type=module", "-e", `
    import { createTask } from './dist/application/task-store.js';
    console.log(JSON.stringify(createTask(process.argv[1], JSON.parse(process.argv[2]))));
  `, root, JSON.stringify(defaults)]);
  const results = (await Promise.all([create(), create()])).map(({ stdout }) => JSON.parse(stdout));
  assert.deepEqual(results.map((result) => result.problems), [[], []]);
  assert.deepEqual(results.map((result) => basename(dirname(result.created.file))).sort(), [`${TODAY}-task`, `${TODAY}-task-2`]);
  assert.equal(new Set(results.map((result) => readCreated(root, result.created.file).frontmatter.id)).size, 2);
});

test("结算锁阻止生命周期与交付入口写入，非 Git 项目也使用同一把锁", (t) => {
  for (const root of [project(t), gitProject(t)]) {
    const task = draft(root);
    const done = doneTask(root);
    for (const [id, action] of [[task.id, () => readyTask(root, task.id)],
      [task.id, () => cancelTask(root, task.id, { reason: "取消" })],
      [done.id, () => closeTask(root, done.id, { paths: ["new"] })],
      [done.id, () => deliverTask(root, done.id, { authorization: "同意", message: "交付" })]]) {
      const before = findTask(root, id);
      const result = withTaskRunLock(root, id, 0, action, assert.fail);
      assert.equal(result.kind, "refused");
      assert.match(result.problems.join("\n"), /稍后重试/);
      assert.deepEqual(findTask(root, id), before);
    }
  }
});

test("创建一个任务：文件能解析，输出 id 和路径", (t) => {
  const dir = project(t);
  const created = knit(dir, "task", "new", "--title", "交接只传需求部分", "--slug", "handoff");
  assert.equal(created.code, 0, created.stderr);
  const file = `.knit/tasks/${TODAY}-handoff/task.md`;
  const document = readCreated(dir, file);
  assert.equal(created.stdout, `已创建 交接只传需求部分（${document.frontmatter.id}）\n${file}\n`);
  assert.match(document.frontmatter.id, /^k-[0-9a-f]{12}$/);
  assert.deepEqual(
    { ...document.frontmatter, id: null, createdAt: null },
    { id: null, title: "交接只传需求部分", workflow: "feature", status: "draft", stage: null, verification: "self", parent: null, dependsOn: [], priority: "P2", createdAt: null },
  );
  assert.equal(new Date(document.frontmatter.createdAt).toISOString(), document.frontmatter.createdAt);
  assert.equal(document.requirement, "## 目标与范围\n\n## 完成条件\n\n## 待澄清\n\n## 相关资料");
  assert.equal(document.result, null);
  assert.deepEqual(readdirSync(join(dir, `.knit/tasks/${TODAY}-handoff`)), ["task.md"]);

  // 已归档的任务也算存在，可以作上级和依赖。
  const archived = { ...document, frontmatter: { ...document.frontmatter, id: "k-0123456789ab", status: "delivered" } };
  mkdirSync(join(dir, ".knit/tasks/archive/2026-10/10-01-old"), { recursive: true });
  writeFileSync(join(dir, ".knit/tasks/archive/2026-10/10-01-old/task.md"), renderTaskDocument(archived));
  draft(dir, { title: "子任务: 含冒号", verification: "independent", priority: "P0", parent: document.frontmatter.id,
    dependsOn: [document.frontmatter.id, "k-0123456789ab"] });
  const childDocument = readCreated(dir, `.knit/tasks/${TODAY}-task/task.md`);
  assert.deepEqual(
    { ...childDocument.frontmatter, id: null, createdAt: null },
    {
      id: null, title: "子任务: 含冒号", workflow: "feature", status: "draft", stage: null, verification: "independent",
      parent: document.frontmatter.id, dependsOn: [document.frontmatter.id, "k-0123456789ab"], priority: "P0", createdAt: null,
    },
  );
});

test("task new 记录所选工种，旧归档按当前默认工种展示", (t) => {
  const dir = project(t);
  const file = join(dir, ".knit/workflow.yaml");
  writeFileSync(file, readFileSync(new URL("../assets/templates/workflow.yaml", import.meta.url)));
  const created = knit(dir, "task", "new", "--title", "修复边界", "--workflow", "bugfix");
  assert.equal(created.code, 0, created.stderr);
  const task = readCreated(dir, created.stdout.trim().split("\n")[1]);
  assert.equal(task.frontmatter.workflow, "bugfix");
  assert.match(knit(dir, "task", "show", task.frontmatter.id).stdout, /工种: bugfix（缺陷修复）/);
  const invalid = knit(dir, "task", "new", "--title", "无效", "--workflow", "unknown");
  assert.equal(invalid.code, 1);
  assert.match(invalid.stderr, /unknown.*feature、bugfix、refactor、investigate/);
  const legacy = knit(dir, "task", "new", "--title", "归档");
  const path = join(dir, legacy.stdout.trim().split("\n")[1]);
  const original = readFileSync(path, "utf8");
  assert.match(original, /^workflow: feature$/m);
  writeFileSync(path, original.replace("workflow: feature\n", "").replace("status: draft", "status: delivered"));
  const archive = join(dir, ".knit/tasks/archive/2026-12");
  mkdirSync(archive, { recursive: true });
  renameSync(dirname(path), join(archive, basename(dirname(path))));
  writeFileSync(file, readFileSync(file, "utf8").replace("defaultWorkflow: feature", "defaultWorkflow: refactor"));
  const shown = knit(dir, "task", "show", parseTaskDocument(original).document.frontmatter.id);
  assert.equal(shown.code, 0, shown.stderr);
  assert.match(shown.stdout, /工种: refactor（结构重构）/);
});

test("多引用只扫描一次，识别活跃、主检出归档和 Worktree 交付并保留报错顺序", (t) => {
  const root = runProject(t);
  const active = draft(root);
  const archived = draft(root, { slug: "archived" });
  assert.equal(cancelTask(root, archived.id, { reason: "取消" }).kind, "cancelled");
  const done = closeFixture(root);
  finish(root, done, prepare(root, done));
  assert.equal(closeTask(root, done.id, { result: "完成", paths: [] }).kind, "done");
  writeFileSync(join(root, ".knit/config.json"), '{"worktree":{"enabled":false}}');
  const delivery = deliverTask(root, done.id, { authorization: "已同意", message: "完成" });
  assert.equal(delivery.kind, "delivered");
  assert.equal(delivery.archiveRoot, worktreeOf(root, done));
  draft(root, { parent: active.id, dependsOn: [archived.id, done.id, active.id] });

  const scans = t.mock.method(fs, "readdirSync");
  syncBuiltinESMExports();
  try {
    assert.deepEqual(createTask(root, { ...defaults, parent: "missing-parent",
      dependsOn: [active.id, "missing-a", archived.id, done.id, "missing-b"] }), { created: null, problems: [
      "--parent 指定的任务不存在：missing-parent", "--depends-on 指定的任务不存在：missing-a", "--depends-on 指定的任务不存在：missing-b",
    ] });
    assert.equal(scans.mock.calls.filter((call) => call.arguments[0] === join(root, ".knit/tasks")).length, 1);
  } finally {
    scans.mock.restore();
    syncBuiltinESMExports();
  }
});

test("同名目录加序号，归档里的同名目录也算；名称里的其它字符换成 -", (t) => {
  const dir = project(t);
  const first = draft(dir, { slug: "handoff" });
  const second = draft(dir, { slug: "handoff" });
  assert.equal(second.dir, `.knit/tasks/${TODAY}-handoff-2`);
  assert.notEqual(first.id, second.id);
  mkdirSync(join(dir, `.knit/tasks/archive/2026-10/${TODAY}-handoff-3`), { recursive: true });
  for (const slug of ["handoff", "交接 hand/off！", "！！"]) draft(dir, { slug });
  assert.deepEqual(taskDirs(dir), [
    `${TODAY}-hand-off`, `${TODAY}-handoff`, `${TODAY}-handoff-2`, `${TODAY}-handoff-4`, `${TODAY}-task`, "archive",
  ]);
});

test("省略 --slug 时优先从含英文词的标题提取短名，纯中文退回 task，显式 --slug 保持原样", (t) => {
  const dir = project(t);
  const english = knit(dir, "task", "new", "--title", "Fix login timeout");
  assert.equal(english.code, 0, english.stderr);
  assert.equal(english.stdout.trim().split("\n")[1], `.knit/tasks/${TODAY}-fix-login-timeout/task.md`);

  const mixed = createTask(dir, { title: "修复 Pi 桥接 timeout 问题", verification: "self", priority: "P2", parent: null, dependsOn: [] });
  assert.equal(mixed.created.file, `.knit/tasks/${TODAY}-pi-timeout/task.md`);

  const longTitle = createTask(dir, {
    title: "Refactor very long workflow validation pipeline with extra descriptive words",
    verification: "self", priority: "P2", parent: null, dependsOn: [],
  });
  const longSlug = basename(dirname(longTitle.created.file)).slice(`${TODAY}-`.length);
  assert.ok(longSlug.length <= 48 && !longSlug.endsWith("-"), `unexpected long slug: ${longSlug}`);
  assert.equal(longSlug, "refactor-very-long-workflow-validation-pipeline");

  const chinese = knit(dir, "task", "new", "--title", "修复登录超时");
  assert.equal(chinese.code, 0, chinese.stderr);
  assert.equal(chinese.stdout.trim().split("\n")[1], `.knit/tasks/${TODAY}-task/task.md`);

  const explicit = knit(dir, "task", "new", "--title", "任意标题", "--slug", "CustomName");
  assert.equal(explicit.code, 0, explicit.stderr);
  assert.equal(explicit.stdout.trim().split("\n")[1], `.knit/tasks/${TODAY}-CustomName/task.md`);
});

test("参数不对时不创建，说明是哪个参数", (t) => {
  const dir = project(t);
  const existing = draft(dir).id;
  const before = taskDirs(dir);
  for (const [options, expected] of [
    [{ parent: "k-000000000000" }, /--parent.*k-000000000000/],
    [{ dependsOn: [existing, "k-111111111111"] }, /--depends-on.*k-111111111111/],
  ]) {
    const result = createTask(dir, { ...defaults, ...options });
    assert.equal(result.created, null);
    assert.match(result.problems.join("\n"), expected);
    assert.ok(!result.problems.join("\n").includes(existing));
  }
  // 枚举由 Commander 在进入应用层前校验。
  for (const [option, value, expected] of [["--verification", "strict", /none, self, independent/], ["--priority", "P9", /P0, P1, P2, P3/]]) {
    const result = knit(dir, "task", "new", "--title", "不该出现", option, value);
    assert.equal(result.code, 1);
    assert.match(result.stderr, expected);
  }
  assert.deepEqual(taskDirs(dir), before);

  const bare = project(t);
  rmdirSync(join(bare, ".knit"));
  const result = knit(bare, "task", "new", "--title", "没有项目");
  assert.equal(result.code, 1);
  assert.match(result.stderr, /knit init/);
  assert.deepEqual(readdirSync(bare), []);
});

const scenario = (name, steps = "- WHEN 执行操作\n- THEN 得到结果") => `#### Scenario: ${name}\n${steps}\n`;
const requirementOf = ({ acceptance = "", clarify = "" }) =>
  `## 目标与范围\n\n## 完成条件\n\n${acceptance}\n## 待澄清\n\n${clarify}\n## 相关资料`;
const TWO = `### Requirement: 需求\n${scenario("第一场景")}${scenario("第二场景")}`;

function create(dir, requirement, frontmatter = {}, options = {}) {
  const task = draft(dir, options);
  const document = read(task);
  writeFileSync(task.file, renderTaskDocument({ ...document, requirement, frontmatter: { ...document.frontmatter, ...frontmatter } }));
  return task;
}

const read = (task) => parseTaskDocument(readFileSync(task.file, "utf8")).document;
const record = (task) => JSON.parse(readFileSync(task.record, "utf8"));

test("确认通过：状态变成 ready，记下需求摘要", (t) => {
  const dir = project(t);
  const task = create(dir, requirementOf({ acceptance: TWO, clarify: "- [assumed] 上限按 64 KB\n" }));
  const before = read(task);

  assert.deepEqual(knit(dir, "task", "ready", task.id), {
    code: 0,
    stdout: `已确认 任务（${task.id}）：2 个场景\n还有 1 项 [assumed] 没有得到用户确认\n`,
    stderr: "",
  });
  const after = read(task);
  assert.deepEqual(after, { ...before, frontmatter: { ...before.frontmatter, status: "ready" } });
  assert.deepEqual(record(task), { confirmedDigest: requirementDigest(after), changedPaths: [], runs: [], authorization: null });
  assert.equal(currentStatus(read(task), record(task)), "ready");

  // self／none 的任务可以不写场景，完成条件用普通列表。
  const plain = create(dir, requirementOf({ acceptance: "- 能跑通\n" }), {}, { slug: "plain", verification: "none" });
  assert.deepEqual(readyTask(dir, plain.id), { kind: "ready", title: "任务", scenarios: 0, assumed: 0, warnings: [] });
});

test("确认需求时对正文受保护路径和重复自动注入资料输出非阻断提示", (t) => {
  const dir = runProject(t);
  mkdirSync(join(dir, ".knit/standards"), { recursive: true });
  writeFileSync(join(dir, ".knit/standards/development.md"), "---\ntitle: 开发规范\nstages: [implement, review]\n---\n\n规则\n");
  writeFileSync(join(dir, "AGENTS.md"), "# 根规范\n");
  const req = [
    "## 目标与范围",
    "顺手更新 `.knit/standards/development.md` 里的命令。",
    "## 完成条件",
    "- 骨架可编译",
    "## 待澄清",
    "无。",
    "## 相关资料",
    "- `AGENTS.md` — 根目录入口",
    "- `.knit/standards/development.md` — 编码规范",
  ].join("\n");
  const task = create(dir, req, {}, { slug: "warn", verification: "self" });

  const result = knit(dir, "task", "ready", task.id);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /已确认 任务（k-[0-9a-f]{12}）：0 个场景/);
  assert.match(result.stdout, /提示：需求正文提到了受保护路径（\.knit\/standards\/development\.md）/);
  assert.match(result.stdout, /提示：「相关资料」列出了会自动注入的文件（AGENTS\.md、\.knit\/standards\/development\.md）/);
  assert.equal(read(task).frontmatter.status, "ready");
});

test("不满足时拒绝并说明怎么改，不写文件", (t) => {
  const dir = project(t);
  for (const [requirement, fields, check] of [
    [requirementOf({ acceptance: TWO, clarify: "- [blocking] 上限是多少\n- [blocking] 超出时怎么办\n- [blocking] 谁确认\n- [blocking] 第四项" }), {},
      (result) => { assert.equal(result.blocking, 4); assert.deepEqual(result.blockingItems, ["上限是多少", "超出时怎么办", "谁确认"]); }],
    [requirementOf({ acceptance: `### Requirement: 需求\n${scenario("缺一步", "- WHEN 执行操作")}` }), {},
      (result) => assert.match(result.scenarioIssues.join("\n"), /缺一步.*THEN/)],
    [requirementOf({ acceptance: "- 能跑通" }), { verification: "independent" }, (result) => assert.equal(result.missingScenarios, true)],
    [requirementOf({ acceptance: "### Requirement: 空的", clarify: "- [blocking] 没定" }), {},
      (result) => { assert.equal(result.blocking, 1); assert.equal(result.scenarioIssues.length, 1); }],
  ]) {
    const task = create(dir, requirement, fields);
    const before = readFileSync(task.file, "utf8");
    const result = readyTask(dir, task.id);
    assert.equal(result.kind, "invalidRequirement");
    check(result);
    assert.equal(readFileSync(task.file, "utf8"), before);
    assert.equal(existsSync(task.record), false);
  }
  assert.match(readyTask(dir, "k-000000000000").problems[0], /没有任务/);
  for (const status of ["done", "delivered", "cancelled"]) {
    const ended = create(dir, requirementOf({ acceptance: TWO }), { status });
    assert.match(readyTask(dir, ended.id).problems[0], new RegExp(`任务已经结束（${status}）.*新建一个任务`));
    assert.equal(existsSync(ended.record), false);
  }
});

test("确认后改了需求要重新确认；没改时不写文件", (t) => {
  const dir = project(t);
  const task = create(dir, requirementOf({ acceptance: TWO }));
  assert.equal(readyTask(dir, task.id).kind, "ready");
  const confirmed = [readFileSync(task.file, "utf8"), readFileSync(task.record, "utf8")];

  assert.deepEqual(readyTask(dir, task.id), { kind: "alreadyReady", title: "任务" });
  assert.deepEqual([readFileSync(task.file, "utf8"), readFileSync(task.record, "utf8")], confirmed);

  // 正在某个环节里的任务：需求没变时不需要重新确认。
  const active = { ...read(task), frontmatter: { ...read(task).frontmatter, status: "active", stage: "implement" } };
  writeFileSync(task.file, renderTaskDocument(active));
  const refused = readyTask(dir, task.id);
  assert.equal(refused.kind, "refused");
  assert.match(refused.problems[0], /任务正在 implement 环节，需求没有变化，不需要重新确认/);

  // 改了需求：回到 ready、环节清空，摘要更新。
  const changed = requirementOf({ acceptance: `${TWO}${scenario("第三场景")}` });
  writeFileSync(task.file, renderTaskDocument({ ...active, requirement: changed }));
  assert.equal(currentStatus(read(task), record(task)), "draft");
  assert.deepEqual(readyTask(dir, task.id), { kind: "ready", title: "任务", scenarios: 3, assumed: 0, warnings: [] });
  const after = read(task);
  assert.equal(after.frontmatter.status, "ready");
  assert.equal(after.frontmatter.stage, null);
  assert.equal(after.requirement, changed);
  assert.equal(record(task).confirmedDigest, requirementDigest(after));
  assert.notEqual(record(task).confirmedDigest, JSON.parse(confirmed[1]).confirmedDigest);

  // 读入之后文件被别人改过：不覆盖，说明是哪个文件。
  const stored = findTask(dir, task.id);
  const edited = renderTaskDocument({ ...after, requirement: `${changed}\n\n别人加的一行` });
  writeFileSync(task.file, edited);
  const recordBefore = readFileSync(task.record, "utf8");
  const conflicts = saveTask(dir, stored, stored.document, { ...stored.record, confirmedDigest: null });
  assert.equal(conflicts.length, 1);
  assert.match(conflicts[0], /task\.md 在读入之后被改过/);
  assert.equal(readFileSync(task.file, "utf8"), edited);
  assert.equal(readFileSync(task.record, "utf8"), recordBefore);
});

// 两个文件的预检都读到原内容后插入一次写入，版本比较和原子写入仍由真实实现执行。
function afterVersionCheck(t, task, change, action) {
  const read = fs.readFileSync;
  const reads = t.mock.method(fs, "readFileSync", (path, ...args) => {
    const bytes = read(path, ...args);
    if (path === task.record && reads.mock.calls.at(-1)?.arguments[0] === task.file) {
      reads.mock.restore();
      syncBuiltinESMExports();
      change();
    }
    return bytes;
  });
  syncBuiltinESMExports();
  try {
    return action();
  } finally {
    reads.mock.restore();
    syncBuiltinESMExports();
  }
}

test("saveTask 返回原子写入时发现的版本冲突并保留并发修改", (t) => {
  const root = project(t);
  const task = closeFixture(root);
  for (const path of [task.record, task.file]) {
    const stored = findTask(root, task.id);
    const edited = `${readFileSync(path, "utf8")}\n`;
    const conflicts = afterVersionCheck(t, task, () => writeFileSync(path, edited),
      () => saveTask(root, stored, stored.document, { ...stored.record }));
    assert.deepEqual(conflicts, [`${task.dir}/${basename(path)} 在读入之后被改过，没有写入；重新运行一次`]);
    assert.equal(readFileSync(path, "utf8"), edited);
  }
});

// 在 record.json 的原子重命名成功后插入一次并发编辑，随后恢复真实文件操作。
function afterRecordWrite(t, task, change) {
  const rename = fs.renameSync;
  const hook = t.mock.method(fs, "renameSync", (source, target) => {
    rename(source, target);
    if (target !== task.record) return;
    hook.mock.restore();
    syncBuiltinESMExports();
    change();
  });
  syncBuiltinESMExports();
  t.after(() => { hook.mock.restore(); syncBuiltinESMExports(); });
}

test("派发登记后 task.md 冲突会撤回记录，直接重派只启动一次 worker", async (t) => {
  const root = runProject(t);
  const task = closeFixture(root);
  fs.appendFileSync(task.record, "\n");
  const [markdown, originalRecord] = files(task);
  const workerCommand = t.mock.fn((run) => [process.execPath, "-e", "process.stdout.write(process.argv[1])", run.id]);
  const start = () => startRun({ root, taskId: task.id, workflow: workflowOf(root), config: loadConfig(root).config, model: null, workerCommand });
  afterRecordWrite(t, task, () => {
    assert.equal(record(task).runs[0].endedAt, null);
    fs.appendFileSync(task.file, "\n");
  });

  assert.deepEqual(start(), { run: null, problems: [`${task.dir}/task.md 在读入之后被改过，没有写入；重新运行一次`] });
  assert.equal(workerCommand.mock.callCount(), 0);
  assert.deepEqual(files(task), [`${markdown}\n`, originalRecord]);
  assert.deepEqual(readdirSync(join(root, RUNS_DIR)), []);

  const retry = start();
  assert.deepEqual(retry.problems, []);
  assert.equal(workerCommand.mock.callCount(), 1);
  assert.deepEqual(record(task).runs.map((run) => run.id), [retry.run.id]);
  assert.deepEqual(readdirSync(join(root, RUNS_DIR)), [retry.run.id]);
  const waited = await waitRun(root, task.id, undefined, Date.now() + 5000, { pollMs: 10 });
  assert.deepEqual(waited.problems, []);
  assert.equal(waited.timedOut, undefined);
  assert.equal(readFileSync(join(root, retry.run.dir, "worker.log"), "utf8"), retry.run.id);
});

test("task.md 冲突只撤回本次创建或更新的 record.json，保留第三方版本", (t) => {
  const root = project(t);
  for (const [ready, replaced] of [[false, false], [false, true], [true, true]]) {
    const task = closeFixture(root, { ready });
    const stored = findTask(root, task.id);
    const thirdParty = renderTaskRecord({ ...stored.record, changedPaths: ["third-party.txt"] });
    afterRecordWrite(t, task, () => {
      fs.appendFileSync(task.file, "\n");
      if (replaced) writeFileSync(task.record, thirdParty);
    });
    const conflicts = saveTask(root, stored, stored.document, { ...stored.record, changedPaths: ["this-write.txt"] });
    assert.match(conflicts[0], /task\.md 在读入之后被改过/);
    assert.equal(existsSync(task.record), replaced);
    if (replaced) assert.equal(readFileSync(task.record, "utf8"), thirdParty);
  }
});

test("单执行器结算遇到原子写入版本冲突时重读并保留清理失败的续聊阻断标记", (t) => {
  const root = runProject(t);
  const task = closeFixture(root);
  const run = prepare(root, task);
  const cleanRun = t.mock.fn(() => { throw new Error("无法删除临时文件"); });
  const result = afterVersionCheck(t, task, () => {
    assert.equal(taskRunLockHeld(root, task.id), true);
    writeFileSync(task.record, renderTaskRecord({ ...record(task), changedPaths: ["concurrent.txt"] }));
  }, () => finishRun({ root, taskId: task.id, runId: run.id, workflow: workflowOf(root),
    agents: { ...agents, pi: { ...agents.pi, cleanRun } }, failure: null, verdict: null, sessionFile: null }));
  assert.deepEqual(result, []);
  const latest = record(task);
  assert.deepEqual(latest.changedPaths, ["concurrent.txt"]);
  assert.equal(cleanRun.mock.callCount(), 1);
  assert.ok(latest.runs[0].endedAt);
  assert.equal(latest.runs[0].failure, "执行清理失败：无法删除临时文件");
  assert.equal(latest.runs[0].resumeBlocked, true);
});

const REQUIREMENT =
  "## 目标与范围\n\n交接只传需求部分。\n\n## 完成条件\n\n### Requirement: 交接\n#### Scenario: 只传需求\n- WHEN 派发\n- THEN 只有需求部分\n\n## 待澄清\n\n## 相关资料";

function closeFixture(dir, { ready = true, ...options } = {}) {
  const task = create(dir, REQUIREMENT, {}, options);
  if (ready) assert.equal(readyTask(dir, task.id).kind, "ready");
  return task;
}

const close = (dir, task, options = {}) => closeTask(dir, task.id, { result: "做完了", paths: [], ...options });
const files = (task) => [readFileSync(task.file, "utf8"), existsSync(task.record) ? readFileSync(task.record, "utf8") : null];
const runOf = (id, stage, verdict) => ({
  id,
  stage,
  startedAt: "2026-11-15T01:00:00.000Z",
  endedAt: "2026-11-15T01:10:00.000Z",
  verdict,
  failure: null,
  requirementDigest: "x",
  changedPaths: [],
  sessionFile: null,
  resumeId: null,
  agent: "pi",
});

test("完成一个已确认的任务：状态 done，写下结果，登记改动文件", (t) => {
  const dir = project(t);
  const task = closeFixture(dir);
  const before = read(task);
  writeFileSync(task.record, renderTaskRecord({ ...record(task), changedPaths: ["next/src/c.ts", "next/src/a.ts"] }));

  assert.deepEqual(
    knit(dir, "task", "close", task.id, "--result", "  做完了  ", "--paths", "next/src/b.ts", "./next/src/a.ts", "--reason", "不用写"),
    { code: 0, stdout: `已完成 任务（${task.id}）\n`, stderr: "" },
  );
  const after = read(task);
  assert.deepEqual(after, { ...before, frontmatter: { ...before.frontmatter, status: "done" }, result: "做完了" });
  assert.equal(readFileSync(task.file, "utf8").includes(REQUIREMENT), true);
  assert.equal(requirementDigest(after), requirementDigest(before));
  assert.deepEqual(record(task), {
    confirmedDigest: requirementDigest(before),
    changedPaths: ["next/src/a.ts", "next/src/b.ts", "next/src/c.ts"],
    runs: [],
    authorization: null,
  });
  assert.equal(currentStatus(read(task), record(task)), "done");

  // 正在某个环节里的任务也可以完成；不给 --paths 时不登记。
  const active = closeFixture(dir, { slug: "active" });
  writeFileSync(
    active.file,
    renderTaskDocument({ ...read(active), frontmatter: { ...read(active).frontmatter, status: "active", stage: "implement" } }),
  );
  assert.equal(close(dir, active, { result: "做完了\n\n未验证：无。" }).kind, "done");
  assert.deepEqual(
    [read(active).frontmatter.status, read(active).frontmatter.stage, read(active).result, record(active).changedPaths],
    ["done", null, "做完了\n\n未验证：无。", []],
  );
});

test("done 任务仅补录路径，保留手工排版的结果并更新交付预览", (t) => {
  const dir = gitProject(t);
  const task = closeFixture(dir, { verification: "independent" });
  assert.equal(close(dir, task, { reason: "用户要求", paths: ["z.ts"] }).kind, "done");
  const markdown = readFileSync(task.file, "utf8").replace("status: done", 'status: "done"') + "\n\n";
  writeFileSync(task.file, markdown);
  writeFileSync(join(dir, "a.ts"), "a");
  const before = record(task);
  const updated = knit(dir, "task", "close", task.id, "--paths", "b.ts", "a.ts", "./a.ts");
  assert.deepEqual(updated, { code: 0, stdout: `已补录 任务（${task.id}）的改动路径：a.ts、b.ts\n`, stderr: "" });
  assert.equal(readFileSync(task.file, "utf8"), markdown);
  assert.deepEqual(record(task), { ...before, changedPaths: ["a.ts", "b.ts", "z.ts"] });
  const preview = deliverTask(dir, task.id, { preview: true });
  assert.equal(preview.kind, "preview");
  assert.deepEqual(preview.preview.commit.files.map((file) => file.path), ["a.ts"]);
  assert.deepEqual(preview.preview.commit.others, []);
});

test("补录路径仍受状态、确认摘要、未结束执行和参数约束", (t) => {
  const dir = project(t);
  const task = closeFixture(dir);
  const refuse = (options, message) => {
    const before = files(task);
    const result = closeTask(dir, task.id, options);
    assert.equal(result.kind, "refused");
    assert.match(result.problems.join("\n"), message);
    assert.deepEqual(files(task), before);
  };
  const paths = ["a.ts"];
  for (const status of ["ready", "active"]) {
    writeFileSync(task.file, renderTaskDocument({ ...read(task), frontmatter: { ...read(task).frontmatter, status, stage: status === "active" ? "implement" : null } }));
    refuse({ paths }, /--result 不能为空/);
    refuse({ paths: [""], result: "完成" }, /--paths 要写项目内的相对路径/);
  }
  assert.equal(close(dir, task).kind, "done");
  const done = read(task);
  for (const options of [{ paths: [] }, { paths, result: "" }, { paths, reason: "" }]) {
    refuse(options, /改总结直接编辑 task.md 的「结果」.*仅传 --paths/);
  }
  const before = files(task);
  const invalid = knit(dir, "task", "close", task.id, "--paths", "../outside", "/absolute");
  assert.equal(invalid.code, 1);
  assert.match(invalid.stderr, /相对路径：\.\.\/outside/);
  assert.match(invalid.stderr, /相对路径：\/absolute/);
  assert.deepEqual(files(task), before);
  refuse({ paths: [""] }, /项目内的相对路径/);
  for (const status of ["draft", "delivered", "cancelled"]) {
    writeFileSync(task.file, renderTaskDocument({ ...done, frontmatter: { ...done.frontmatter, status } }));
    refuse({ paths }, /需求还没有确认|任务已经结束/);
  }
  writeFileSync(task.file, renderTaskDocument({ ...done, requirement: `${done.requirement}\n\n新增需求` }));
  refuse({ paths }, /需求与确认记录不符/);
  writeFileSync(task.file, renderTaskDocument(done));
  writeFileSync(task.record, renderTaskRecord({ ...record(task), runs: [{ ...runOf("r-1", "implement", null), endedAt: null }] }));
  refuse({ paths }, /执行 r-1 还没有结束/);
});

test("不能完成时说明下一步，不写文件", (t) => {
  const dir = project(t);
  const draft = closeFixture(dir, { ready: false });
  const stale = closeFixture(dir, { slug: "stale" });
  writeFileSync(stale.file, renderTaskDocument({ ...read(stale), requirement: `${REQUIREMENT}\n\n- 确认后加的一条` }));
  for (const task of [draft, stale]) {
    const before = files(task);
    assert.deepEqual(close(dir, task), { kind: "refused", problems: [`需求还没有确认，或确认之后改过；先运行 knit task ready ${task.id}`] });
    assert.deepEqual(files(task), before);
  }

  const ready = closeFixture(dir, { slug: "ready" });
  const before = files(ready);
  for (const [options, expected] of [
    [{ result: "  " }, /^--result 不能为空/],
    [{ paths: ["next/a.ts", "/etc/passwd", "../outside.ts", "next/../../b.ts"] }, /相对路径：\/etc\/passwd\n.*\.\.\/outside\.ts\n.*next\/\.\.\/\.\.\/b\.ts$/],
  ]) {
    const result = close(dir, ready, options);
    assert.equal(result.kind, "refused");
    assert.match(result.problems.join("\n"), expected);
    assert.deepEqual(files(ready), before);
  }
  assert.match(close(dir, { id: "k-000000000000" }).problems[0], /没有任务/);
  assert.equal(close(dir, ready).kind, "done");
  const done = files(ready);
  assert.match(close(dir, ready).problems[0], /任务已经完成；要改总结直接编辑 task\.md 的「结果」/);
  assert.deepEqual(files(ready), done);
  for (const status of ["delivered", "cancelled"]) {
    writeFileSync(ready.file, renderTaskDocument({ ...read(ready), frontmatter: { ...read(ready).frontmatter, status } }));
    assert.match(close(dir, ready).problems[0], new RegExp(`任务已经结束（${status}）`));
  }
});

test("独立审查任务按 Knit 审查记录决定是否需要收尾说明", (t) => {
  const dir = project(t);
  const task = closeFixture(dir, { verification: "independent" });
  const before = files(task);
  for (const reason of [undefined, "", " \t "]) {
    const refused = close(dir, task, { reason });
    assert.equal(refused.kind, "refused");
    assert.deepEqual(refused.problems, [REFUSED]);
    assert.deepEqual(files(task), before);
  }

  const native = closeFixture(dir, { verification: "independent", slug: "native" });
  assert.equal(close(dir, native, { reason: "  原生子 Agent 已独立检查并通过  " }).kind, "done");
  assert.equal(read(native).result, "做完了\n\n未通过 Knit 独立审查记录，按说明完成：原生子 Agent 已独立检查并通过");

  // 最后一条带结论的执行不是 pass：仍然拒绝。
  const withRuns = (target, ...runs) => {
    const requirementDigest = record(target).confirmedDigest;
    writeFileSync(target.record, renderTaskRecord({ ...record(target), runs: runs.map((run) => ({ ...run, requirementDigest })) }));
  };
  withRuns(task, runOf("r-1", "review", "pass"), runOf("r-2", "review", "changes_requested"), runOf("r-3", "implement", null));
  assert.equal(close(dir, task).kind, "refused");

  assert.equal(close(dir, task, { reason: "用户要求" }).kind, "done");
  assert.equal(read(task).result, "做完了\n\n未通过 Knit 独立审查记录，按说明完成：用户要求");
  assert.equal(read(task).frontmatter.status, "done");

  // 审查通过之后不需要理由，给了也不写进结果。
  const reviewed = closeFixture(dir, { verification: "independent", slug: "reviewed" });
  withRuns(reviewed, runOf("r-1", "review", "pass"), runOf("r-2", "implement", null));
  assert.equal(close(dir, reviewed).kind, "refused");
  withRuns(reviewed, ...record(reviewed).runs, runOf("r-3", "review", "pass"));
  assert.equal(close(dir, reviewed, { reason: "用户要求" }).kind, "done");
  assert.equal(read(reviewed).result, "做完了");
});

const MONTH = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;

const cancelDraft = (dir, options) => draft(dir, { title: "取消任务", ...options });
const cancel = (dir, task, reason = "不做了") => cancelTask(dir, task.id, { reason });
const readDirectory = (dir, taskDir) => parseTaskDocument(readFileSync(join(dir, taskDir, "task.md"), "utf8")).document;
/** `.knit` 下每个文件的路径和内容摘要，排好序：前后两次一样，就是文件和目录都没有变。 */
const tree = (dir) =>
  readdirSync(join(dir, ".knit"), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .map((file) => `${createHash("sha256").update(readFileSync(file)).digest("hex")}  ${relative(dir, file)}`)
    .sort();

test("取消并归档：目录移到当月的归档目录，状态 cancelled，写下原因", (t) => {
  const dir = project(t);
  const task = cancelDraft(dir, { slug: "drop" });
  const child = cancelDraft(dir, { slug: "child", parent: task.id });
  const before = readDirectory(dir, task.dir);
  const archivedDir = `.knit/tasks/archive/${MONTH}/${task.dir.split("/").at(-1)}`;

  assert.deepEqual(knit(dir, "task", "cancel", task.id, "--reason", " 不做了 "), {
    code: 0,
    stdout: `已取消 取消任务（${task.id}）\n${archivedDir}\n`,
    stderr: "",
  });
  assert.equal(existsSync(join(dir, task.dir)), false);
  assert.deepEqual(readDirectory(dir, archivedDir), {
    frontmatter: { ...before.frontmatter, status: "cancelled" },
    requirement: before.requirement,
    result: "已取消：不做了",
  });
  // 取消没有内容要记，不会多出一个空的 record.json。
  assert.deepEqual(readdirSync(join(dir, archivedDir)), ["task.md"]);

  // 子任务不跟着取消。
  const tasks = scanTasks(dir);
  assert.deepEqual(tasks.filter((item) => !item.archived).map((item) => item.id), [child.id]);
  assert.deepEqual(tasks.filter((item) => item.archived).map((item) => [item.id, item.dir]), [[task.id, archivedDir]]);

  // 已完成、有结果的任务：原因接在原来的结果后面；正在环节里的任务取消后环节清空。
  const done = cancelDraft(dir, { slug: "done" });
  writeFileSync(
    join(dir, done.dir, "task.md"),
    renderTaskDocument({ ...readDirectory(dir, done.dir), frontmatter: { ...readDirectory(dir, done.dir).frontmatter, status: "active", stage: "review" }, result: "做了一半。" }),
  );
  assert.equal(cancel(dir, done, "方向变了").kind, "cancelled");
  const cancelled = readDirectory(dir, `.knit/tasks/archive/${MONTH}/${done.dir.split("/").at(-1)}`);
  assert.deepEqual(
    [cancelled.frontmatter.status, cancelled.frontmatter.stage, cancelled.result],
    ["cancelled", null, "做了一半。\n\n已取消：方向变了"],
  );
});

test("只有最后一个子任务取消归档时才输出父任务提示", (t) => {
  const dir = project(t);
  const parent = draft(dir, { title: "发布计划" });
  const first = draft(dir, { parent: parent.id });
  const last = draft(dir, { parent: parent.id });
  const before = files(parent);
  const cancelChild = (child) => knit(dir, "task", "cancel", child.id, "--reason", "范围调整");
  const early = cancelChild(first);
  assert.equal(early.code, 0, early.stderr);
  assert.doesNotMatch(early.stdout, /已无活跃子任务/);
  assert.deepEqual(files(parent), before);
  const result = cancelChild(last);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout.trimEnd().split("\n").at(-1), new RegExp(`父任务 发布计划（${parent.id}，draft）下已无活跃子任务`));
  assert.deepEqual(files(parent), before);
});

test("父任务已归档、缺失或活跃目录无法核实时，子任务仍可归档", (t) => {
  for (const state of ["archived", "missing", "unreadable"]) {
    for (const action of ["deliver", "cancel"]) {
      const dir = project(t);
      const parent = draft(dir);
      const child = action === "deliver" ? doneTask(dir, [], parent.id) : draft(dir, { parent: parent.id });
      if (state === "archived") assert.equal(cancel(dir, parent).kind, "cancelled");
      if (state === "missing") rmSync(join(dir, parent.dir), { recursive: true });
      if (state === "unreadable") mkdirSync(join(dir, ".knit/tasks/zzz/task.md"), { recursive: true });
      const result = action === "deliver" ? deliverTask(dir, child.id, { authorization: "已同意" }) : cancel(dir, child);
      assert.equal(result.kind, action === "deliver" ? "delivered" : "cancelled");
      assert.equal(result.parent, null);
    }
  }
});

test("执行中拒绝重确认，即使需求已变也保留原确认摘要", (t) => {
  const root = runProject(t);
  const task = closeFixture(root);
  const run = prepare(root, task);
  for (const extra of ["", "\n新增需求"]) {
    if (extra) writeFileSync(task.file, renderTaskDocument({ ...read(task), requirement: REQUIREMENT + extra }));
    const before = files(task);
    const result = readyTask(root, task.id);
    assert.equal(result.kind, "refused");
    assert.match(result.problems[0], new RegExp(`${run.id} 还没有结束.*knit run cancel ${task.id}`));
    assert.deepEqual(files(task), before);
  }
});

test("取消归档移动失败会恢复原状态和结果，排除故障后可以重试", (t) => {
  const root = project(t);
  const task = closeFixture(root);
  assert.equal(close(root, task).kind, "done");
  const before = files(task);
  const target = join(root, ".knit/tasks/archive", MONTH, basename(task.dir));
  mkdirSync(target, { recursive: true });
  writeFileSync(join(target, "occupied"), "已有文件");
  const result = cancel(root, task);
  assert.equal(result.kind, "refused");
  assert.match(result.problems[0], /取消归档失败.*(?:ENOTEMPTY|EEXIST|EPERM)/);
  assert.deepEqual(files(task), before);
  assert.equal(readFileSync(join(target, "occupied"), "utf8"), "已有文件");
  rmSync(target, { recursive: true });
  const retry = cancel(root, task);
  assert.equal(retry.kind, "cancelled");
  assert.equal(readDirectory(root, retry.archiveDir).result, "做完了\n\n已取消：不做了");
});

test("跨目标检出归档遇到 EXDEV 时移走完整目录并清理暂存目录", (t) => {
  const root = project(t);
  const target = project(t);
  const task = closeFixture(root);
  const stored = findTask(root, task.id);
  const before = filesOf(root, task);
  const expected = `.knit/tasks/archive/${MONTH}/${basename(task.dir)}`;
  const rename = t.mock.method(fs, "renameSync");
  rename.mock.mockImplementationOnce((source, destination) => {
    assert.equal(source, join(root, task.dir));
    assert.equal(destination, join(target, expected));
    throw Object.assign(new Error("cross-device link"), { code: "EXDEV" });
  });
  syncBuiltinESMExports();
  try {
    assert.equal(archiveTask(root, stored, target), expected);
    assert.equal(existsSync(join(root, task.dir)), false);
    assert.deepEqual(filesOf(target, { dir: expected }), before);
    assert.deepEqual(readdirSync(join(target, dirname(expected))), [basename(expected)]);
  } finally {
    rename.mock.restore();
    syncBuiltinESMExports();
  }
});

test("已经结束的任务不能取消，文件和目录都不变", (t) => {
  const dir = project(t);
  const task = cancelDraft(dir);
  const open = cancelDraft(dir, { slug: "open" });
  assert.equal(cancel(dir, task).kind, "cancelled");
  const before = tree(dir);
  assert.deepEqual(cancel(dir, task), { kind: "refused", problems: ["任务已经结束（cancelled），不能取消"] });
  assert.deepEqual(cancel(dir, open, "  "), { kind: "refused", problems: ["--reason 不能为空：写为什么不做了"] });
  const missing = "k-000000000000";
  assert.deepEqual(previewCancelTask(dir, missing), cancel(dir, { id: missing }));
  for (const args of [["task", "show", missing], ["run", "status", missing], ["task", "cancel", missing, "--preview"]]) {
    const result = knit(dir, ...args, "--json");
    assert.equal(result.code, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /没有任务/);
  }
  assert.deepEqual(previewCancelTask(dir, task.id), { kind: "refused", problems: ["任务已经结束（cancelled），不能取消"] });
  assert.deepEqual(tree(dir), [...before, `${createHash("sha256").digest("hex")}  .knit/.runtime/${open.id}.lock`].sort());

  const delivered = readDirectory(dir, open.dir);
  writeFileSync(join(dir, open.dir, "task.md"), renderTaskDocument({ ...delivered, frontmatter: { ...delivered.frontmatter, status: "delivered" } }));
  const after = tree(dir);
  assert.deepEqual(previewCancelTask(dir, open.id), { kind: "refused", problems: ["任务已经结束（delivered），不能取消"] });
  assert.match(cancel(dir, open).problems[0], /任务已经结束（delivered）/);
  assert.deepEqual(tree(dir), after);
});

const EMPTY_RECORD = { confirmedDigest: null, changedPaths: [], runs: [], authorization: null };

/** 直接改写临时项目里的任务文件；`change` 拿到解析出的文档，返回要写回的文档。 */
function rewrite(dir, task, change, record) {
  const file = join(dir, task.dir, "task.md");
  const document = change(parseTaskDocument(readFileSync(file, "utf8")).document);
  writeFileSync(file, renderTaskDocument(document));
  if (record !== undefined) writeFileSync(join(dir, task.dir, "record.json"), renderTaskRecord(record(document)));
}

const withFrontmatter = (fields) => (document) => ({ ...document, frontmatter: { ...document.frontmatter, ...fields } });

test("task list：按优先级和创建时间排，写坏的排在最后", (t) => {
  const dir = project(t);
  assert.deepEqual(knit(dir, "task", "list"), { code: 0, stdout: "没有任务\n", stderr: "" });
  for (const value of ["0", "-2", "2.5", "3x", "", "01", "9007199254740992"]) {
    const invalid = knit(dir, "task", "list", `--limit=${value}`);
    assert.notEqual(invalid.code, 0);
    assert.match(invalid.stderr, /--limit.*正整数/);
  }

  const second = draft(dir, { title: "乙", slug: "b" });
  const first = draft(dir, { title: "甲", slug: "a", priority: "P0" });
  const third = draft(dir, { title: "丙", slug: "c" });
  const archived = draft(dir, { title: "旧的", slug: "old" });
  assert.equal(readyTask(dir, first.id).kind, "ready");
  rewrite(dir, first, (document) => ({ ...document, requirement: `${document.requirement}\n\n- 新加的一条` }));
  rewrite(dir, second, withFrontmatter({ status: "active", stage: "implement" }), (document) => ({
    ...EMPTY_RECORD,
    confirmedDigest: requirementDigest(document),
  }));
  rewrite(dir, archived, withFrontmatter({ status: "delivered" }));
  const archivedMonths = ["2026-10", "2026-09", "2026-12"];
  archivedMonths.forEach((month) => mkdirSync(join(dir, ".knit/tasks/archive", month), { recursive: true }));
  const archiveDoc = read(archived);
  const newest = ".knit/tasks/archive/2026-12/newest";
  const important = ".knit/tasks/archive/2026-09/important";
  const archivedBroken = ".knit/tasks/archive/2026-09/broken";
  for (const [archiveDir, id, priority, createdAt] of [
    [newest, "k-aaaaaaaaaaaa", "P2", "2030-01-04T00:00:00.000Z"],
    [important, "k-bbbbbbbbbbbb", "P1", "2030-01-04T00:00:00Z"],
    [archivedBroken, "k-cccccccccccc", "PX", "2030-01-01T00:00:00Z"],
  ]) {
    mkdirSync(join(dir, archiveDir));
    writeFileSync(join(dir, archiveDir, "task.md"), renderTaskDocument(withFrontmatter({ id, priority, createdAt })(archiveDoc)));
  }
  rewrite(dir, archived, withFrontmatter({ createdAt: "2030-01-01T00:00:00Z" }));
  renameSync(join(dir, archived.dir), join(dir, ".knit/tasks/archive/2026-10/10-01-old"));
  mkdirSync(join(dir, ".knit/tasks/00-broken"));
  writeFileSync(join(dir, ".knit/tasks/00-broken/task.md"), "只有正文\n");
  writeFileSync(join(dir, third.dir, "record.json"), "{");

  const all = scanTasks(dir, "all");
  assert.deepEqual(scanTasks(dir), all);

  // 若碰到另一组的 task.md，读取目录会报错，而不是安静地被输出过滤掉。
  const archiveTrap = join(dir, ".knit/tasks/archive/2026-09/unread/task.md");
  mkdirSync(archiveTrap, { recursive: true });
  assert.deepEqual(scanTasks(dir, "active"), all.filter((task) => !task.archived));
  const listed = knit(dir, "task", "list");
  assert.equal(listed.code, 0, listed.stderr);
  const lines = listed.stdout.trimEnd().split("\n");
  assert.deepEqual(lines.slice(0, 2), [`P0  ${first.id}  draft（待完善，确认后改过需求）  甲`, `P2  ${second.id}  active(implement)  乙`]);
  assert.match(lines[2], /^\.knit\/tasks\/00-broken：task\.md：没有开头字段/);
  assert.match(lines[3], new RegExp(`^${third.dir}：record\\.json：不是合法的 JSON`));
  assert.equal(lines.length, 4);

  const active = JSON.parse(knit(dir, "task", "list", "--json", "--limit=1").stdout);
  assert.deepEqual([active.archive, active.total, active.limit, active.tasks.length], [false, 2, 1, 1]);
  assert.deepEqual([active.tasks[0].id, active.tasks[0].dir, active.tasks[0].status], [first.id, first.dir, "draft"]);
  assert.ok(active.tasks[0].readiness.reasons.length);
  assert.deepEqual(active.broken.map((entry) => entry.dir), [".knit/tasks/00-broken", third.dir]);
  assert.deepEqual(active.unmergedBranches, []);
  const invalid = knit(dir, "task", "list", "--limit=0", "--json");
  assert.deepEqual(invalid, { code: 1, stdout: "", stderr: "--limit 需要正整数\n" });

  rmdirSync(archiveTrap);
  mkdirSync(join(dir, ".knit/tasks/unread/task.md"), { recursive: true });
  assert.deepEqual(scanTasks(dir, "archived"), all.filter((task) => task.archived));
  mkdirSync(join(dir, newest, "record.json")); // 归档列表只读头部，尝试读取记录会报错。
  const listedArchive = knit(dir, "task", "list", "--archive");
  assert.equal(listedArchive.code, 0, listedArchive.stderr);
  assert.equal(listedArchive.stderr, "");
  const archive = JSON.parse(knit(dir, "task", "list", "--archive", "--grep=旧", "--limit=1", "--json").stdout);
  assert.deepEqual([archive.archive, archive.total, archive.tasks.length, archive.tasks[0].dir], [true, 3, 1, newest]);
  const [newestLine, tiedLine, olderLine, ...rest] = listedArchive.stdout.trimEnd().split("\n");
  assert.deepEqual([newestLine, tiedLine, olderLine], [
    "P2  k-aaaaaaaaaaaa  delivered  旧的", "P1  k-bbbbbbbbbbbb  delivered  旧的", `P2  ${archived.id}  delivered  旧的`,
  ]);
  const list = (...args) => knit(dir, "task", "list", "--archive", ...args).stdout.trimEnd().split("\n");
  assert.deepEqual(list("--grep=旧", "--limit=2"), [newestLine, tiedLine, "仅显示前 2 条，共 3 条"]);
  assert.deepEqual(list("--grep=K-AAAA", "--limit=1"), [newestLine]);
  assert.deepEqual(list("--grep=missing"), ["没有匹配的任务"]);
  assert.deepEqual(rest, []);
});

test("task list：七个损坏目录仅显示前五条和剩余数量", (t) => {
  const root = project(t);
  const dirs = Array.from({ length: 7 }, (_, i) => `.knit/tasks/broken-${i}`);
  for (const dir of dirs) {
    mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, dir, "task.md"), "只有正文\n");
  }
  const listed = knit(root, "task", "list");
  assert.equal(listed.code, 0, listed.stderr);
  const lines = listed.stdout.trimEnd().split("\n");
  assert.deepEqual(lines.slice(0, -1).map((line) => line.split("：task.md：")[0]), dirs.slice(0, 5));
  assert.equal(lines.at(-1), "另有 2 个损坏目录未列出");
});

test("task list：子任务逐层排序，只标出未满足的依赖和未合并的非活跃分支", (t) => {
  const dir = gitProject(t);
  const old = draft(dir, { slug: "delivered" });
  const dropped = draft(dir, { slug: "cancelled" });
  const parent = draft(dir, { title: "父任务" });
  const later = draft(dir, { title: "低优先级子任务", parent: parent.id });
  const child = draft(dir, { title: "高优先级子任务", parent: parent.id, priority: "P0" });
  const grandchild = draft(dir, { title: "孙任务", parent: child.id, dependsOn: [later.id, dropped.id, old.id] });
  const orphan = draft(dir, { title: "父任务已归档", parent: old.id, priority: "P1" });
  assert.equal(cancel(dir, dropped).kind, "cancelled");
  rewrite(dir, old, withFrontmatter({ status: "delivered" }), () => ({ ...EMPTY_RECORD, worktreeEnabled: true }));
  writeFileSync(join(dir, child.dir, "record.json"), renderTaskRecord({ ...EMPTY_RECORD, worktreeEnabled: true }));
  renameSync(join(dir, old.dir), join(dir, ".knit/tasks/archive", MONTH, basename(old.dir)));

  const branch = `knit/${basename(old.dir)}`;
  const tip = git(dir, "commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "交付");
  for (const name of [branch, `knit/${basename(child.dir)}`, "other"]) git(dir, "branch", name, tip);
  git(dir, "branch", "knit/already-merged", "HEAD");
  const lines = [
    `P1  ${orphan.id}  draft（待完善）  父任务已归档  父:${old.id}`,
    `P2  ${parent.id}  draft（待完善）  父任务`,
    `  P0  ${child.id}  draft（待完善）  高优先级子任务`,
    `    P2  ${grandchild.id}  draft（待完善）  孙任务  阻塞:${later.id}, ${dropped.id}`,
    `  P2  ${later.id}  draft（待完善）  低优先级子任务`,
  ];
  const before = [...lines];
  before[3] += `, ${old.id}`;
  const listed = knit(dir, "task", "list");
  assert.equal(listed.code, 0, listed.stderr);
  const hints = ["", "尚未合并进 HEAD 的任务分支，可在当前检出运行：", `  git merge --no-edit '${branch}'`];
  const filtered = (...args) => knit(dir, "task", "list", ...args).stdout.trimEnd().split("\n");
  assert.deepEqual(filtered("--grep=子任务", "--limit=1"), [`P0  ${child.id}  draft（待完善）  高优先级子任务  父:${parent.id}`, "仅显示前 1 条，共 2 条", ...hints]);
  assert.deepEqual(filtered(`--grep=${grandchild.id.toUpperCase()}`), [before[3].trimStart().replace("  阻塞:", `  父:${child.id}  阻塞:`), ...hints]);
  assert.deepEqual(filtered("--grep=missing"), ["没有匹配的任务", ...hints]);
  assert.deepEqual(filtered("--limit=3"), [...before.slice(0, 3), "仅显示前 3 条，共 5 条", ...hints]);
  assert.deepEqual(listed.stdout.trimEnd().split("\n"), [...before, ...hints]);
  git(dir, "merge", "--ff-only", branch);
  assert.deepEqual(knit(dir, "task", "list"), { code: 0, stdout: `${lines.join("\n")}\n`, stderr: "" });
});

test("task list：逐个识别批次成员进程，流程损坏或缺失时仍能查看运行态", (t) => {
  const dir = runProject(t);
  const running = draft(dir, { title: "执行中" });
  const waiting = draft(dir, { title: "等待汇总" });
  const members = ["first", "second"].map((executor) => ({ ...runOf(`r-${executor}`, "review", "pass"),
    agent: "pi", batchId: "b-review", executor, resumeId: null }));
  for (const task of [running, waiting]) {
    const createdAt = task === running ? "2026-11-15T10:00:00+08:00" : "2026-11-15T03:00:00Z";
    rewrite(dir, task, withFrontmatter({ status: "active", stage: "review", verification: "independent", createdAt }), (doc) => ({
      ...EMPTY_RECORD, confirmedDigest: requirementDigest(doc), runs: members.map((member) => ({
        ...member, id: `${member.id}-${task.id}`, requirementDigest: requirementDigest(doc),
        ...(task === running ? { startedAt: new Date(Date.now() - 180000).toISOString(), endedAt: null, verdict: null }
          : { verdict: member.executor === "first" ? "pass" : "changes_requested" }),
      })),
    }));
  }
  for (const member of record(running).runs) {
    const runDir = join(dir, RUNS_DIR, member.id);
    mkdirSync(runDir, { recursive: true });
    writeFileSync(join(runDir, "worker.json"), JSON.stringify({ pid: process.pid,
      start: member.executor === "first" ? procStartTicks(process.pid) : "another-process" }));
  }
  const expected = `P2  ${running.id}  active(review)  执行中  first:运行中 3m  second:进程已退出\nP2  ${waiting.id}  active(review)  等待汇总`;
  assert.deepEqual(knit(dir, "task", "list"), { code: 0, stdout: `${expected}  待裁决\n`, stderr: "" });
  const workflow = join(dir, ".knit/workflow.yaml");
  writeFileSync(workflow, "stages: [");
  assert.deepEqual(knit(dir, "task", "list"), { code: 0, stdout: `${expected}\n`, stderr: "" });
  rmSync(workflow);
  assert.deepEqual(knit(dir, "task", "list"), { code: 0, stdout: `${expected}\n`, stderr: "" });
});

test("按 ID 从最近月份查找，短头排除无关正文，超长头仍能命中", (t) => {
  const root = project(t);
  const active = draft(root);
  const archive = join(root, ".knit/tasks/archive");
  const target = "k-aaaaaaaaaaaa";
  const other = "k-bbbbbbbbbbbb";
  const markdown = readFileSync(active.file, "utf8");
  const crlf = markdown.replaceAll("\n", "\r\n");
  writeFileSync(active.file, crlf);
  const activeMatch = findTask(root, active.id);
  assert.equal(activeMatch.dir, active.dir);
  assert.equal(activeMatch.versions.task, createHash("sha256").update(crlf).digest("hex"));
  const boundaryId = "k-cccccccccccc";
  // 前 2048 字节截止于 ---；读完整行才知道它是 YAML 起始标记，后面还有 ID。
  const prefix = "---\r\n#".padEnd(2048 - "\r\n---".length, "x") + "\r\n---";
  for (const [dir, text] of [
    ["2025-01/old", markdown.replace(active.id, target)],
    ["2026-10/a", crlf.replace(active.id, other) + "正文".repeat(5000)],
    ["2026-10/b", markdown.replace(`id: ${active.id}`, `---\n# ${"长".repeat(2048)}\nid: ${target}`)],
    ["2026-10/c", crlf.replace("---", `${prefix} # YAML`).replace(active.id, boundaryId)],
  ]) {
    mkdirSync(join(archive, dir), { recursive: true });
    writeFileSync(join(archive, dir, "task.md"), text);
  }
  assert.deepEqual(scanTasks(root, "archived").map((task) => task.id), [target, other, target, boundaryId]);
  mkdirSync(join(archive, "2025-01/first/task.md"), { recursive: true });
  const unrelated = fs.statSync(join(archive, "2026-10/a/task.md")).ino;
  const original = fs.readFileSync;
  const reads = t.mock.method(fs, "readFileSync", (file, ...args) => {
    assert.notEqual((typeof file === "number" ? fs.fstatSync(file) : fs.statSync(file)).ino, unrelated);
    return original(file, ...args);
  });
  syncBuiltinESMExports();
  try {
    const recent = findTask(root, target);
    assert.equal(recent.dir, ".knit/tasks/archive/2026-10/b");
    assert.deepEqual([...findArchivedTasks(root, [target])], [recent]);
    const boundary = findTask(root, boundaryId);
    assert.equal(boundary.dir, ".knit/tasks/archive/2026-10/c");
    assert.equal(boundary.document.frontmatter.id, boundaryId);
  } finally {
    reads.mock.restore();
    syncBuiltinESMExports();
  }
});

test("按 ID 查找跳过无关归档的记录与 YAML，同时保留损坏任务和手写 ID 的查找语义", (t) => {
  const root = project(t);
  const active = draft(root);
  const [broken, normal, quoted, alias, , , unread] = writeArchiveHistory(root, read(active));
  const editArchive = (dir, change) => {
    const file = join(dir, "task.md");
    writeFileSync(file, change(readFileSync(file, "utf8")));
  };
  editArchive(quoted, (text) => text.replace(`id: ${basename(quoted)}`, `"id": "${basename(quoted)}" # 手写 ID`));
  const aliasId = "k-ffffffffffff";
  editArchive(alias, (text) => text.replace("title: 任务", `title: &key id\n*key : ${aliasId}`));
  const expected = new Map(scanTasks(root).map((task) => [task.id, task]));
  // 仍是正常输出的顶层键；完整解读这份 YAML 会遇到未定义锚点。
  editArchive(unread, (text) => text.replace("title: 任务", "title: *missing"));
  const unreadRecord = join(unread, "record.json");
  rmSync(unreadRecord);
  mkdirSync(unreadRecord);

  for (const id of [active.id, basename(broken), basename(normal), basename(quoted), aliasId]) {
    assert.equal(expected.has(id), true, id);
    assert.deepEqual(findTask(root, id), expected.get(id));
  }
  assert.equal(findTask(root, basename(alias)), null);
  assert.equal(findTask(root, "k-000000000000"), null);
  const shown = knit(root, "task", "show", basename(broken));
  assert.equal(shown.code, 1);
  assert.match(shown.stderr, /^task\.md：开头字段不是合法的 YAML：/);
});

test("齐备的独立审查草稿在列表、详情和上下文中提示用户确认", (t) => {
  const dir = runProject(t);
  const task = create(dir, requirementOf({ acceptance: TWO, clarify: "- [assumed] 默认上限" })
    .replace("## 目标与范围", "## 目标与范围\n展示上限。"), { verification: "independent" });
  const list = knit(dir, "task", "list");
  assert.equal(list.code, 0, list.stderr);
  assert.ok(list.stdout.includes(`P2  ${task.id}  draft（待确认）  任务`));
  for (const args of [["task", "show"], ["context"]]) {
    const result = knit(dir, ...args, task.id);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /^状态: draft（待确认）$/m);
    assert.ok(result.stdout.includes(`需求已齐备，含 1 项未确认假设 [assumed]，待用户确认（确认后运行 knit task ready ${task.id}）`));
  }
});

test("task show：标题、状态、场景数、待澄清数和改动文件", (t) => {
  const dir = project(t);
  const parent = draft(dir, { title: "上级", slug: "parent" });
  const task = draft(dir, { title: "交接只传需求部分", slug: "handoff", parent: parent.id, dependsOn: [parent.id] });
  const requirement = [
    "## 目标与范围",
    "",
    "## 完成条件",
    "",
    "### Requirement: 交接",
    "#### Scenario: 只传需求",
    "- WHEN 派发",
    "- THEN 只有需求部分",
    "#### Scenario: 超出上限",
    "- WHEN 超出",
    "- THEN 提示",
    "",
    "## 待澄清",
    "",
    "- [blocking] 上限是多少",
    "- [blocking] 谁确认结果",
    "",
    "## 相关资料",
  ].join("\n");
  rewrite(
    dir,
    task,
    (document) => ({ ...document, requirement }),
    () => ({
      ...EMPTY_RECORD,
      changedPaths: ["next/src/b.ts", "next/src/a.ts"],
      runs: [
        runOf("r-normal", "implement", null),
        { ...runOf("r-failed", "review", null), failure: "进程退出\n退出码 1" },
        { ...runOf("r-verdict", "review", "pass"), agent: "antigravity", batchId: "b-1", executor: "reader" },
        {
          id: "r-1",
          stage: "implement",
          startedAt: "2026-11-15T01:00:00.000Z",
          endedAt: null,
          verdict: null,
          failure: null,
          requirementDigest: "x",
          changedPaths: ["next/src/a.ts"],
          sessionFile: null,
          resumeId: null,
          agent: "pi",
        },
      ],
    }),
  );

  assert.deepEqual(knit(dir, "task", "show", task.id), {
    code: 0,
    stdout: [
      "标题: 交接只传需求部分",
      `ID: ${task.id}`,
      "状态: draft（待完善）",
      `下一步: 缺少目标与范围、还有 2 项 [blocking]。请先补齐需求，用户确认后运行 knit task ready ${task.id}`,
      "工种: feature",
      "验证: self",
      "优先级: P2",
      `父任务: ${parent.id}`,
      `依赖: ${parent.id}`,
      `目录: ${task.dir}`,
      "完成条件: 2 个场景",
      "待澄清: 2 项 blocking，0 项 assumed",
      "  - 上限是多少",
      "  - 谁确认结果",
      "执行历史（4 次）:",
      "  r-normal  implement  Agent: pi  正常结束",
      "  r-failed  review  Agent: pi  失败: 进程退出 退出码 1",
      "  r-verdict  review/reader  Agent: antigravity  结论: pass",
      "  r-1  implement  Agent: pi  进行中",
      "改动文件（2）:",
      "  next/src/a.ts",
      "  next/src/b.ts",
      "",
    ].join("\n"),
    stderr: "",
  });

  const detail = JSON.parse(knit(dir, "task", "show", task.id, "--json").stdout);
  assert.deepEqual([detail.id, detail.workflow, detail.dir, detail.parent, detail.status], [task.id, "feature", task.dir, parent.id, "draft"]);
  assert.deepEqual([detail.worktree, detail.commit, detail.clarifications.blocking, detail.runs.length], [null, null, 2, 4]);
  assert.match(detail.nextAction, /还有 2 项/);
  assert.deepEqual(detail.changedPaths, ["next/src/a.ts", "next/src/b.ts"]);

  // 没有内容的项写“无”；没有改动文件时不打印这一项；写法问题跟在场景数后面。
  assert.equal(readyTask(dir, parent.id).kind, "ready");
  rewrite(dir, parent, (document) => ({ ...document, requirement: "## 完成条件\n### Requirement: 空的" }));
  mkdirSync(worktreeOf(dir, parent), { recursive: true });
  const bare = knit(dir, "task", "show", parent.id).stdout;
  assert.doesNotMatch(bare, /Worktree:|执行历史/);
  assert.match(bare, /^状态: draft（待完善，确认后改过需求）$/m);
  assert.ok(bare.includes("缺少目标与范围、场景写法有问题"));
  assert.match(bare, /^父任务: 无\n依赖: 无\n/m);
  assert.match(bare, /^完成条件: 0 个场景，1 处写法问题\n待澄清: 0 项 blocking，0 项 assumed\n$/m);
  assert.equal(bare.includes("改动文件"), false);

  // 已归档的也能查到。
  mkdirSync(join(dir, ".knit/tasks/archive/2026-10"), { recursive: true });
  renameSync(join(dir, parent.dir), join(dir, ".knit/tasks/archive/2026-10/10-01-parent"));
  assert.match(knit(dir, "task", "show", parent.id).stdout, /^目录: \.knit\/tasks\/archive\/2026-10\/10-01-parent$/m);

  assert.deepEqual(readTask(dir, "k-000000000000"), { kind: "refused", problems: ["没有任务 k-000000000000；用 knit task list 查看现有任务"] });
  writeFileSync(join(dir, task.dir, "record.json"), JSON.stringify({ ...EMPTY_RECORD, owner: "me" }));
  assert.deepEqual(readTask(dir, task.id), { kind: "refused", problems: ["record.json：多了字段 owner"] });
});

test("task.md 写坏了：按 id 的命令说出哪里坏了", (t) => {
  const dir = project(t);
  const task = draft(dir, { title: "写坏的", slug: "broken" });
  const file = join(dir, task.dir, "task.md");
  writeFileSync(file, readFileSync(file, "utf8").replace("priority: P2", "priority: PX").replace(`id: ${task.id}`, `id: "${task.id}" # 手写 ID`));

  for (const command of [["task", "show"], ["context"], ["run", "status"]]) {
    const result = knit(dir, ...command, task.id);
    assert.equal(result.code, 1, command.join(" "));
    assert.equal(result.stdout, "", command.join(" "));
    assert.match(result.stderr, /^task\.md：字段 priority 的值不对：.*\n$/, command.join(" "));
    assert.equal(result.stderr.includes("没有任务"), false, command.join(" "));
  }
});

test("改过的需求回退 draft，同项目未改的任务仍是 ready", (t) => {
  const dir = project(t);
  const task = draft(dir, { title: "改过需求" });
  const kept = draft(dir, { title: "没改需求", slug: "kept" });
  const confirmed = (document) => ({ ...EMPTY_RECORD, confirmedDigest: requirementDigest(document) });
  rewrite(dir, task, withFrontmatter({ status: "ready" }), confirmed);
  rewrite(dir, kept, withFrontmatter({ status: "ready" }), confirmed);
  const status = (task) => { const stored = findTask(dir, task.id); return currentStatus(stored.document, stored.record); };
  assert.equal(status(task), "ready");
  rewrite(dir, task, (document) => ({ ...document, requirement: `${document.requirement}\n\n- 新加的一条` }));
  assert.equal(status(task), "draft");
  assert.equal(status(kept), "ready");
});

const REFUSED = "独立审查的任务需要在 Knit 审查通过后才能完成；如已通过其他方式完成审查或用户明确要求直接完成，加 --reason <说明>";
const workflowOf = (dir) => parseWorkflow(readFileSync(join(dir, ".knit/workflow.yaml"), "utf8")).workflow;
const filesOf = (dir, task) => ["task.md", "record.json"].map((name) => readFileSync(join(dir, task.dir, name), "utf8"));

function prepare(dir, task) {
  const { run, problems } = prepareRun({
    root: dir,
    taskId: task.id,
    workflow: workflowOf(dir),
    config: loadConfig(dir).config,
    model: null,
  });
  assert.deepEqual(problems, []);
  return run;
}
function finish(dir, task, run, { verdict = null, failure = null } = {}) {
  const problems = finishRun({
    agents,
    root: dir,
    taskId: task.id,
    runId: run.id,
    workflow: workflowOf(dir),
    verdict,
    failure,
    sessionFile: null,
  });
  assert.deepEqual(problems, []);
}
/** 实现正常结束，审查结论 pass。 */
function reviewed(dir, task) {
  finish(dir, task, prepare(dir, task));
  const review = prepare(dir, task);
  assert.equal(review.stage.id, "review");
  finish(dir, task, review, { verdict: "pass" });
}

test("有执行没结束时不能完成或取消", (t) => {
  const dir = runProject(t);
  const task = closeFixture(dir);
  const run = prepare(dir, task);
  const before = filesOf(dir, task);
  const refusal = { kind: "refused", problems: [`任务 ${task.id} 的执行 ${run.id} 还没有结束；等它结束，或运行 knit run cancel ${task.id}`] };
  assert.deepEqual(close(dir, task), refusal);
  assert.deepEqual(cancel(dir, task), refusal);
  assert.deepEqual(filesOf(dir, task), before);
  assert.equal(existsSync(join(dir, ".knit/tasks/archive")), false);
  finish(dir, task, run);
  assert.equal(close(dir, task).kind, "done");
});

test("需求改过之后以前的审查通过不算", (t) => {
  const dir = runProject(t);

  const changed = closeFixture(dir, { verification: "independent" });
  reviewed(dir, changed);
  const file = join(dir, changed.dir, "task.md");
  writeFileSync(file, readFileSync(file, "utf8").replace(REQUIREMENT, `${REQUIREMENT}\n\n- 改过的需求`));
  assert.equal(readyTask(dir, changed.id).kind, "ready");
  const before = filesOf(dir, changed);
  const refused = close(dir, changed);
  assert.deepEqual(refused, { kind: "refused", problems: [REFUSED] });
  assert.deepEqual(filesOf(dir, changed), before);

  const unchanged = closeFixture(dir, { verification: "independent" });
  reviewed(dir, unchanged);
  const done = close(dir, unchanged);
  assert.equal(done.kind, "done");

  // 最后一次审查是失败的执行，再往前一次是 pass。
  const failedLater = closeFixture(dir, { verification: "independent" });
  reviewed(dir, failedLater);
  const record = join(dir, failedLater.dir, "record.json");
  const stored = JSON.parse(readFileSync(record, "utf8"));
  const failed = { ...stored.runs.at(-1), id: "r-000000000000", verdict: null, failure: "执行者中途退出" };
  writeFileSync(record, `${JSON.stringify({ ...stored, runs: [...stored.runs, failed] }, null, 2)}\n`);
  assert.deepEqual(close(dir, failedLater), { kind: "refused", problems: [REFUSED] });
});

test("在 Git 仓库里交付过的任务显示提交", (t) => {
  const dir = gitProject(t);
  const task = doneTask(dir);
  const message = join(project(t), "message.txt");
  writeFileSync(message, "feat: 加问候语\n\n说明一行\n");
  assert.equal(deliverTask(dir, task.id, { authorization: "user:1a2b3c4d", messageFile: message }).kind, "delivered");
  // 之后别的提交不影响查到的是哪一次。
  const commit = git(dir, "log", "-1", "--format=%h");
  writeFileSync(join(dir, "later.txt"), "later\n");
  git(dir, "add", "later.txt");
  git(dir, "commit", "-q", "-m", "later", "-m", `正文示例\nKnit-Task: ${task.id}\n示例结束`);

  assert.equal(taskCommit(readTask(dir, task.id).task), `${commit} feat: 加问候语`);
});

test("没有提交可以显示时没有这一行", (t) => {
  const plain = project(t);
  const delivered = doneTask(plain);
  assert.equal(deliverTask(plain, delivered.id, { authorization: "user:1a2b3c4d" }).kind, "delivered");
  const repository = gitProject(t);
  const done = doneTask(repository);

  assert.equal(taskCommit(readTask(plain, delivered.id).task), null);
  assert.equal(taskCommit(readTask(repository, done.id).task), null);
});
