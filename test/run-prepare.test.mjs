import { RUNS_DIR } from "../dist/contracts/task.js";
import assert from "node:assert/strict";
import fs, { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { basename, join } from "node:path";
import { test } from "node:test";
import { deliverTask } from "../dist/application/delivery.js";
import { assembleHandoff } from "../dist/application/handoff.js";
import { loadConfig } from "../dist/application/project-config.js";
import { finishRun } from "../dist/application/run-finish.js";
import { arbitrationNotice, prepareRun } from "../dist/application/run-prepare.js";
import { buildTaskStatus, statusLines } from "../dist/application/session-context.js";
import { cancelTask, closeTask, readyTask as confirmTask } from "../dist/application/task-lifecycle.js";
import { archiveDirOf, createTask, findTask } from "../dist/application/task-store.js";
import { takeSnapshot } from "../dist/application/workspace.js";
import { lastPassedReview, nextStep, stageEntries } from "../dist/domain/progress.js";
import { stageRules } from "../dist/domain/report.js";
import { parseTaskDocument, requirementDigest } from "../dist/domain/task.js";
import { parseWorkflow } from "../dist/domain/workflow.js";
import { knit, project } from "./helpers/cli.mjs";
import { commitAll, git } from "./helpers/git.mjs";
import { agents, readyTask, runProject, worktreeOf, writeArchiveHistory } from "./helpers/run.mjs";

// 在 macOS 上直接使用工具链的 Git 来准备和检查各轮派发的快照。
if (process.platform === "darwin") process.env.PATH = `${git(process.cwd(), "--exec-path")}:${process.env.PATH}`;

const workflowOf = (dir, edit = (text) => text) =>
  parseWorkflow(edit(readFileSync(join(dir, ".knit/workflow.yaml"), "utf8"))).workflow;
const prepare = (dir, taskId, { model = null, thinking, workflow = workflowOf(dir) } = {}) =>
  prepareRun({ root: dir, taskId, workflow, config: loadConfig(dir).config, model, thinking });
test("已确认任务的工种被移除时，状态和派发都指出可用工种", (t) => {
  const dir = runProject(t);
  const task = readyTask(dir);
  const file = join(dir, ".knit/workflow.yaml");
  writeFileSync(file, readFileSync(file, "utf8").replace("feature:", "refactor:"));
  assert.deepEqual(prepare(dir, task.id).problems, ["工种 feature 不存在，可用工种：refactor"]);
  const stored = findTask(dir, task.id);
  const status = buildTaskStatus(dir, task.dir, workflowOf(dir), stored.document, stored.record);
  assert.ok(status instanceof Error);
  assert.equal(status.message, "工种 feature 不存在，可用工种：refactor");
});

test("investigate 首次派发在当前检出只读执行，固定 worktreeEnabled", (t) => {
  const dir = runProject(t);
  writeFileSync(join(dir, ".knit/workflow.yaml"), readFileSync(new URL("../assets/templates/workflow.yaml", import.meta.url)));
  writeFileSync(join(dir, ".knit/agents/investigate.md"), "只读调研");
  const task = readyTask(dir, { workflow: "investigate", verification: "self" });
  const before = git(dir, "worktree", "list", "--porcelain");
  const result = prepareRun({ root: dir, taskId: task.id, workflow: workflowOf(dir),
    config: { ...loadConfig(dir).config, worktree: { enabled: true } }, model: "fake/model" });
  assert.deepEqual(result.problems, []);
  assert.equal(result.run.stage.id, "investigate");
  assert.deepEqual(result.run.stage.tools, ["read", "exec", "external"]);
  assert.equal(result.run.worktree.path, dir);
  assert.equal(recordOf(dir, task).worktreeEnabled, false);
  assert.equal(git(dir, "worktree", "list", "--porcelain"), before);
});

const documentOf = (dir, task) => parseTaskDocument(readFileSync(join(dir, task.dir, "task.md"), "utf8")).document;
const recordOf = (dir, task) => JSON.parse(readFileSync(join(dir, task.dir, "record.json"), "utf8"));
const filesOf = (dir, task) => ["task.md", "record.json"].map((file) => readFileSync(join(dir, task.dir, file), "utf8"));
const runDirs = (dir) => (existsSync(join(dir, RUNS_DIR)) ? readdirSync(join(dir, RUNS_DIR)) : []);
/** 直接改写执行记录里的最后一项，当作这次执行已经结束。 */
function endLastRun(dir, task, fields) {
  const record = recordOf(dir, task);
  Object.assign(record.runs.at(-1), { endedAt: "2026-11-15T02:00:00.000Z", ...fields });
  writeFileSync(join(dir, task.dir, "record.json"), `${JSON.stringify(record, null, 2)}\n`);
}

test("损坏的任务 ID 仍报告字段错误，取锁前拒绝派发", (t) => {
  const root = runProject(t);
  const task = readyTask(root);
  const file = join(root, task.dir, "task.md");
  const invalidId = "invalid-id";
  writeFileSync(file, readFileSync(file, "utf8").replace(`id: ${task.id}`, `id: ${invalidId}`));
  const result = prepare(root, invalidId);
  assert.equal(result.run, null);
  assert.match(result.problems.join("\n"), /task\.md：.*id/);
  assert.equal(existsSync(join(root, ".knit/.runtime", `${invalidId}.lock`)), false);
});

test("单执行器在锁内重读记录，并在 worker 登记前拒绝并发派发", (t) => {
  const root = runProject(t);
  const task = readyTask(root);
  const input = { root, taskId: task.id, workflow: workflowOf(root), config: loadConfig(root).config, model: null };
  const recordPath = join(root, task.dir, "record.json");
  const starts = [];
  const read = fs.readFileSync;
  // 第一次查询取得旧字节后，让另一次派发完整入账，再把旧字节交还给第一次查询。
  const reads = t.mock.method(fs, "readFileSync", (path, ...args) => {
    const bytes = read(path, ...args);
    if (path === recordPath) {
      reads.mock.restore();
      syncBuiltinESMExports();
      const winner = prepareRun(input, (run) => {
        starts.push(run.id);
        const before = filesOf(root, task);
        assert.deepEqual(prepareRun(input, assert.fail), {
          run: null, problems: [`任务 ${task.id} 正在准备或结算执行，请稍后重试`],
        });
        assert.deepEqual(filesOf(root, task), before);
      });
      assert.deepEqual(winner.problems, []);
    }
    return bytes;
  });
  syncBuiltinESMExports();
  try {
    const result = prepareRun(input, assert.fail);
    assert.equal(result.run, null);
    assert.match(result.problems.join("\n"), /还没有结束/);
    assert.equal(starts.length, 1);
    assert.deepEqual(recordOf(root, task).runs.map((run) => run.id), starts);
    assert.deepEqual(runDirs(root), starts);
  } finally {
    reads.mock.restore();
    syncBuiltinESMExports();
  }
});

test("能派发时存好交接内容并登记", (t) => {
  const dir = runProject(t);
  const task = readyTask(dir);
  const workflow = workflowOf(dir);
  const document = documentOf(dir, task);
  const expected = assembleHandoff({
    root: dir,
    worktree: worktreeOf(dir, task),
    task: { dir: task.dir, document },
    stage: workflow.stages.implement,
    previous: null,
    limits: loadConfig(dir).config.handoff,
  });
  assert.deepEqual(expected.problems, []);

  const { run, problems } = prepare(dir, task.id, { workflow, thinking: "high" });
  assert.deepEqual(problems, []);
  assert.match(run.id, /^r-[0-9a-f]{12}$/);
  assert.deepEqual(run, { id: run.id, dir: `${RUNS_DIR}/${run.id}`, stage: workflow.stages.implement, worktree: { path: worktreeOf(dir, task), branch: `knit/${basename(task.dir)}` }, agent: "pi", model: "fake/model", thinking: "high" });
  assert.deepEqual(readdirSync(join(dir, run.dir)).sort(), ["before.json", "message.md", "system.md"]);
  assert.ok(readFileSync(join(dir, run.dir, "system.md"), "utf8").startsWith(`${expected.systemPrompt}\n\n<rules>\n`));
  assert.equal(readFileSync(join(dir, run.dir, "message.md"), "utf8"), expected.firstMessage);
  // before.json 记录执行者的检出，不含主检出里的任务和运行资料。
  assert.deepEqual(JSON.parse(readFileSync(join(dir, run.dir, "before.json"), "utf8")), takeSnapshot(worktreeOf(dir, task)));

  const after = documentOf(dir, task);
  assert.deepEqual(after, { ...document, frontmatter: { ...document.frontmatter, status: "active", stage: "implement" } });
  const record = recordOf(dir, task);
  assert.equal(record.runs.length, 1);
  assert.deepEqual(record.runs[0], {
    id: run.id,
    stage: "implement",
    agent: "pi",
    startedAt: record.runs[0].startedAt,
    endedAt: null,
    verdict: null,
    failure: null,
    requirementDigest: requirementDigest(after),
    changedPaths: [],
    sessionFile: null,
    resumeId: null,
  });
  assert.equal(record.runs[0].requirementDigest, record.confirmedDigest);
  assert.equal(record.runs[0].endedAt, null);

  // 失败的执行不算数：再准备还是实现环节；另外给了 model 时用给的
  endLastRun(dir, task, { failure: "执行者中途退出" });
  assert.equal(recordOf(dir, task).runs[0].endedAt, "2026-11-15T02:00:00.000Z");
  const again = prepare(dir, task.id, { model: "other/big-model" });
  assert.deepEqual(again.problems, []);
  assert.equal(again.run.stage.id, "implement");
  assert.equal(again.run.model, "other/big-model");
  assert.equal(recordOf(dir, task).runs.length, 2);
});

test("失败续聊准备沿用规范、需求和 fresh 的回退条件，违规后不恢复旧会话", (t) => {
  const root = runProject(t);
  const task = readyTask(root);
  const workflow = workflowOf(root, (text) => text.replace("  implement:", "  implement:\n    resume: true"));
  const input = { root, taskId: task.id, workflow, config: loadConfig(root).config, model: null, instruction: "继续测试" };
  const first = prepareRun(input).run;
  const resumeId = join(root, first.dir, "session", "native.jsonl");
  const digest = join(root, first.dir, "standards.sha256");
  const failure = "执行者出错：HTTP 429";
  assert.deepEqual(finishRun({ agents, root, taskId: task.id, runId: first.id, workflow,
    verdict: null, failure, resumeId, sessionFile: resumeId }), []);
  assert.equal(Object.hasOwn(recordOf(root, task).runs.at(-1), "resumeBlocked"), false);
  const paths = ["task.md", "record.json"].map((file) => join(root, task.dir, file));
  const baseline = paths.map((path) => readFileSync(path));
  const standards = readFileSync(digest);
  for (const [mode, reason] of [
    ["resume", null], ["fresh", /指定了 --fresh/], ["changed", /需求摘要已变更/],
    ["standards", /适用规范已有更新/], ["missing", /缺少规范摘要/],
    ["执行者提交了改动：HEAD 从 abc 变成 def", /上次执行已阻断续聊/],
    ["执行者改了受保护的文件：.knit/config.json", /上次执行已阻断续聊/],
    ["执行者出错：HTTP 429；执行清理失败：清理异常", /上次执行已阻断续聊/],
  ]) {
    paths.forEach((path, index) => writeFileSync(path, baseline[index]));
    writeFileSync(digest, standards);
    if (mode === "changed") {
      writeFileSync(paths[0], readFileSync(paths[0], "utf8").replace("加一个问候语。", "修改需求。"));
      assert.equal(confirmTask(root, task.id).kind, "ready");
    }
    if (mode === "standards") writeFileSync(digest, "old-digest");
    if (mode === "missing") rmSync(digest);
    if (mode.startsWith("执行者")) endLastRun(root, task, { failure: mode, resumeBlocked: true });
    const { run, problems } = prepareRun({ ...input, fresh: mode === "fresh" });
    assert.deepEqual(problems, [], mode);
    const dir = join(root, run.dir);
    assert.match(readFileSync(join(dir, "message.md"), "utf8"), /<task [\s\S]*<main-instruction>\n继续测试/);
    assert.deepEqual(readFileSync(join(dir, "standards.sha256")), standards);
    if (reason) {
      assert.equal(existsSync(join(dir, "resume-id.txt")), false, mode);
      assert.equal(existsSync(join(dir, "resume-message.md")), false, mode);
      assert.match(readFileSync(join(dir, "worker.log"), "utf8"), reason);
    } else {
      assert.equal(readFileSync(join(dir, "resume-id.txt"), "utf8"), resumeId);
      const message = readFileSync(join(dir, "resume-message.md"), "utf8");
      assert.match(message, /HTTP 429.*检查当前 Worktree 状态.*完整报告/);
      assert.match(message, /<main-instruction>\n继续测试/);
    }
  }
});

test("同 Agent 并行成员共享预检，启动失败时结算未启动成员", (t) => {
  const root = runProject(t);
  const task = readyTask(root);
  const workflow = parseWorkflow("version: 1\nmodel: fake/model\nworkflows: {feature: {stages: [check]}}\nstages:\n  check:\n    tools: [read]\n    executors: [{id: a}, {id: b}, {id: c}]\n").workflow;
  const calls = [];
  const prepared = prepareRun({ root, taskId: task.id, workflow, model: null, config: { ...loadConfig(root).config, worktree: { setup: ["true"] } },
    checkAgent: (agent) => { calls.push(agent); return null; } }, (run) => { if (run.executor === "b") throw new Error("spawn failed"); });
  assert.deepEqual(calls, ["pi", "pi"]);
  assert.match(prepared.problems.join("\n"), /spawn failed/);
  const [first, ...rest] = recordOf(root, task).runs;
  assert.equal(first.endedAt, null);
  assert.equal(rest.length, 2);
  assert.ok(rest.every((run) => run.endedAt && run.failure.includes("spawn failed")));
});

test("省略 agent 时配置逐字段接受，派发按实际客户端校验", (t) => {
  const root = runProject(t);
  const task = readyTask(root);
  const { workflow, validation } = parseWorkflow("version: 1\nworkflows: {feature: {stages: [implement]}}\nstages:\n  implement:\n    model: agy-id\n    thinking: minimal\n");
  assert.deepEqual(validation.issues, []);
  const input = { root, taskId: task.id, workflow, config: loadConfig(root).config, model: null };
  assert.deepEqual(prepareRun(input).problems, ["--model 要写成 provider/模型：agy-id"]);
  const sessionDefaults = { agent: "antigravity", model: null, thinking: null };
  assert.deepEqual(prepareRun({ ...input, sessionDefaults }).problems, ["思考等级只允许 low／medium／high／xhigh／max：minimal"]);
  assert.deepEqual(recordOf(root, task).runs, []);
});

test("不能派发时说明原因，什么都不写", (t) => {
  const dir = runProject(t);
  const created = createTask(dir, { title: "还没确认", slug: "draft", verification: "self", priority: "P2", parent: null, dependsOn: [] });
  assert.deepEqual(created.problems, []);
  const draft = created.created.id;
  const first = readyTask(dir);
  const dependent = readyTask(dir, { dependsOn: [first.id] });
  const second = readyTask(dir);
  const before = [first, dependent, second].map((task) => filesOf(dir, task));

  const refused = [
    [prepare(dir, draft), `需求还没有确认，或确认之后改过；先运行 knit task ready ${draft}`],
    [prepare(dir, dependent.id), `依赖的任务还没有交付：${first.id}（ready）；交付并合并之后再派发`],
    [prepare(dir, first.id, { model: "big-model" }), "--model 要写成 provider/模型：big-model"],
    [prepare(dir, first.id, { thinking: "ultra" }), "思考等级只允许 off／minimal／low／medium／high／xhigh／max：ultra"],
    [prepare(dir, "k-000000000000"), "没有任务 k-000000000000；用 knit task list 查看现有任务"],
  ];
  for (const [result, problem] of refused) assert.deepEqual(result, { run: null, problems: [problem] });
  assert.equal(existsSync(join(dir, ".knit/.runtime/k-000000000000.lock")), false);
  assert.deepEqual(runDirs(dir), []);
  assert.equal(existsSync(join(process.env.KNIT_HOME, "worktrees")), false);
  assert.deepEqual([first, dependent, second].map((task) => filesOf(dir, task)), before);

  // 这个任务自己有一次没结束的执行，拒绝后不增加记录或改写任务文件。
  const { run } = prepare(dir, first.id);
  const running = filesOf(dir, first);
  assert.deepEqual(prepare(dir, first.id), {
    run: null,
    problems: [`任务 ${first.id} 的执行 ${run.id} 还没有结束；等它结束，或运行 knit run cancel ${first.id}`],
  });
  assert.deepEqual(runDirs(dir), [run.id]);
  assert.deepEqual(filesOf(dir, first), running);
  assert.equal(recordOf(dir, first).runs.length, 1);
  assert.equal(existsSync(worktreeOf(dir, second)), false);
  assert.deepEqual(filesOf(dir, second), before[2]);
});

test("task.md 写坏了：说出哪里坏了，不建执行目录", (t) => {
  const dir = runProject(t);
  const task = readyTask(dir);
  const file = join(dir, task.dir, "task.md");
  writeFileSync(file, readFileSync(file, "utf8").replace("priority: P2", "priority: PX"));

  const { run, problems } = prepare(dir, task.id);
  assert.equal(run, null);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /^task\.md：字段 priority 的值不对：/);
  assert.deepEqual(runDirs(dir), []);
});

test("下一个环节拿到上一个环节的报告", (t) => {
  const dir = runProject(t);
  const task = readyTask(dir);
  const implement = prepare(dir, task.id).run;
  endLastRun(dir, task, { changedPaths: ["src/greet.ts", "test/greet.test.ts"] });
  writeFileSync(join(dir, implement.dir, "report.md"), "加了 greet()，测试通过。\n");

  const review = prepare(dir, task.id).run;
  assert.equal(review.stage.id, "review");
  assert.equal(documentOf(dir, task).frontmatter.stage, "review");
  const block = [
    `<previous-report stage="implement" path="${join(dir, implement.dir, "report.md")}">`,
    "改动的文件：",
    "- src/greet.ts",
    "- test/greet.test.ts",
    "",
    "加了 greet()，测试通过。",
    "</previous-report>",
  ].join("\n");
  assert.ok(readFileSync(join(dir, review.dir, "message.md"), "utf8").endsWith(block));

  // 审查这一次失败了，再准备还是审查；上一份报告删掉之后用一句话代替
  endLastRun(dir, task, { failure: "执行者中途退出" });
  rmSync(join(dir, implement.dir, "report.md"));
  const retry = prepare(dir, task.id).run;
  assert.equal(retry.stage.id, "review");
  assert.ok(
    readFileSync(join(dir, retry.dir, "message.md"), "utf8").endsWith(
      block.replace("加了 greet()，测试通过。", "报告原文不在这台机器上。"),
    ),
  );
});

/** 实现、审查两个环节；`review` 是接在审查环节后面的几行。 */
function workflowWith(review, reviewPrompt = ".knit/agents/review.md") {
  const { workflow, validation } = parseWorkflow(
    [
      "version: 1",
      "workflows: {feature: {stages: [implement, review]}}", "stages:",
      "  implement:",
      "    name: 实现",
      "    prompt: .knit/agents/implement.md",
      "  review:",
      "    name: 审查",
      `    prompt: ${reviewPrompt}`,
      ...review,
      "",
    ].join("\n"),
  );
  assert.deepEqual(validation.issues, []);
  return workflow;
}
const REPORT = [
  "    report:",
  "      verdict: [pass, changes_requested, blocked]",
  "      findings: string[]",
  "      changedPaths: paths",
  "      selfVerified: bool",
  "      note: string",
];
const FIXED = [
  "- 不要提交，也不要切换或新建分支。结束时 HEAD 变了，这次执行记为失败。",
  "- 不要修改这些文件，改了这次执行记为失败：.knit/standards/ 下的文件、.knit/workflow.yaml、.knit/config.json、.knit/agents/implement.md、.knit/agents/review.md。",
  "- 你的最后一条消息就是这个环节的报告，会原样交给下一个环节和用户。",
];

test("没有声明报告字段的环节", () => {
  const workflow = workflowWith(REPORT);

  const rules = stageRules(workflow.workflows.feature, workflow.stages.implement);

  assert.equal(rules, ["<rules>", ...FIXED, "</rules>"].join("\n"));
  // 第二条里有 .knit/config.json，所以核对的是没有要 json 代码块的那一条。
  assert.equal(rules.includes("json 代码块"), false);
  assert.equal(rules.replace(".knit/config.json", "").includes("json"), false);
  assert.equal(stageRules(workflow.workflows.feature, workflow.stages.implement), rules);
});

test("声明了报告字段的环节", () => {
  const workflow = workflowWith(REPORT);

  assert.equal(
    stageRules(workflow.workflows.feature, workflow.stages.review),
    [
      "<rules>",
      ...FIXED,
      "- 报告的结尾放一个 json 代码块，给出这些字段：",
      "  - verdict：pass、changes_requested、blocked 之一",
      "  - findings：字符串数组",
      "  - changedPaths：路径数组",
      "  - selfVerified：true 或 false",
      "  - note：字符串",
      "</rules>",
    ].join("\n"),
  );

  const shared = workflowWith(REPORT, ".knit/agents/implement.md");
  assert.equal(
    stageRules(shared.workflows.feature, shared.stages.review).split("\n")[2],
    "- 不要修改这些文件，改了这次执行记为失败：.knit/standards/ 下的文件、.knit/workflow.yaml、.knit/config.json、.knit/agents/implement.md。",
  );

  assert.equal(
    stageRules(workflow.workflows.feature, workflow.stages.implement, false),
    [
      "<rules>",
      ...FIXED,
      "- 报告的结尾放一个 json 代码块，用 changedPaths 列出本轮实际改动的具体文件，以项目根为基准。只读参考文件不列入，没有改动写 []。",
      "</rules>",
    ].join("\n"),
  );
  assert.equal(
    stageRules(workflow.workflows.feature, workflow.stages.review, false),
    [
      "<rules>",
      ...FIXED,
      "- 报告的结尾放一个 json 代码块，给出这些字段：",
      "  - verdict：pass、changes_requested、blocked 之一",
      "  - findings：字符串数组",
      "  - changedPaths：路径数组",
      "  - selfVerified：true 或 false",
      "  - note：字符串",
      "- 在报告结尾的同一个 json 代码块中用 changedPaths 列出本轮实际改动的具体文件，以项目根为基准。只读参考文件不列入，没有改动写 []。",
      "</rules>",
    ].join("\n"),
  );
});

test("派发时写进系统提示", (t) => {
  const dir = runProject(t);
  const task = readyTask(dir);
  const workflow = parseWorkflow(readFileSync(join(dir, ".knit/workflow.yaml"), "utf8")).workflow;
  const stored = findTask(dir, task.id);
  const expected = assembleHandoff({
    root: dir,
    worktree: worktreeOf(dir, task),
    task: { dir: stored.dir, document: stored.document },
    stage: workflow.stages.implement,
    previous: null,
  });

  const { run, problems } = prepareRun({ root: dir, taskId: task.id, workflow, config: loadConfig(dir).config, model: null });

  assert.deepEqual(problems, []);
  assert.equal(
    readFileSync(join(dir, run.dir, "system.md"), "utf8"),
    `${expected.systemPrompt}\n\n${stageRules(workflow.workflows.feature, workflow.stages.implement)}`,
  );
  assert.equal(readFileSync(join(dir, run.dir, "message.md"), "utf8"), expected.firstMessage);
});

const taskFiles = (root, task) => ["task.md", "record.json"].map((file) => readFileSync(join(root, task.dir, file), "utf8"));

function refusedWithoutChanges(root, task, expected) {
  const before = [taskFiles(root, task), runDirs(root), git(root, "worktree", "list", "--porcelain")];
  const refused = prepare(root, task.id);
  assert.equal(refused.run, null);
  assert.equal(refused.problems.length, 1);
  assert.match(refused.problems[0], expected);
  assert.deepEqual([taskFiles(root, task), runDirs(root), git(root, "worktree", "list", "--porcelain")], before);
  assert.equal(existsSync(worktreeOf(root, task)), false);
  assert.equal(git(root, "branch", "--list", `knit/${basename(task.dir)}`), "");
  assert.deepEqual(JSON.parse(taskFiles(root, task)[1]).runs, []);
  return refused.problems[0];
}

["draft", "ready", "active", "done"].forEach((status) => test(`依赖 ${status} 还没有交付，建 Worktree 之前拒绝`, (t) => {
  const root = runProject(t);
  const dependency = readyTask(root, { verification: "self" });
  const task = readyTask(root, { dependsOn: [dependency.id] });
  if (status === "draft") {
    const file = join(root, dependency.dir, "task.md");
    writeFileSync(file, readFileSync(file, "utf8").replace("status: ready", "status: draft"));
  }
  if (status === "active") assert.deepEqual(prepare(root, dependency.id).problems, []);
  if (status === "done") assert.deepEqual(closeTask(root, dependency.id, { result: "还没有交付", paths: [] }), { kind: "done", title: "加问候语" });
  const problem = refusedWithoutChanges(root, task, /依赖的任务还没有交付/);
  assert.ok(problem.includes(`${dependency.id}（${status}）`), problem);
  assert.match(problem, /交付并合并之后再派发/);
}));

test("取消的归档依赖仍拒绝，提示沿用原文", (t) => {
  const root = runProject(t);
  const dependency = readyTask(root);
  const task = readyTask(root, { dependsOn: [dependency.id] });
  assert.equal(cancelTask(root, dependency.id, { reason: "不再需要" }).kind, "cancelled");
  assert.equal(refusedWithoutChanges(root, task, /依赖的任务还没有完成/), `依赖的任务还没有完成：${dependency.id}（cancelled）`);
});

test("依赖在主检出和任务分支都找不到，提示不存在或已交付但未合并", (t) => {
  const root = runProject(t);
  const dependency = readyTask(root);
  const task = readyTask(root, { dependsOn: [dependency.id] });
  rmSync(join(root, dependency.dir), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  const problem = refusedWithoutChanges(root, task, /主检出里找不到/);
  assert.ok(problem.includes(dependency.id), problem);
  assert.match(problem, /可能.*已经.*交付.*还没有合并/);
  assert.match(problem, /不存在/);
});

test("缺失依赖按任务文档的身份定位分支，不依赖 YAML 排版或 Git grep 配置", (t) => {
  const root = runProject(t);
  const dependency = readyTask(root);
  const task = readyTask(root, { dependsOn: [dependency.id] });
  const unrelated = readyTask(root);
  const dependencyFile = join(root, dependency.dir, "task.md");
  writeFileSync(dependencyFile, readFileSync(dependencyFile, "utf8").replace(`id: ${dependency.id}`, `id: "${dependency.id}" # 合法的 YAML`));
  const unrelatedFile = join(root, unrelated.dir, "task.md");
  writeFileSync(unrelatedFile, `${readFileSync(unrelatedFile, "utf8")}\n示例：\n\n\`\`\`yaml\nid: ${dependency.id}\n\`\`\`\n`);
  commitAll(root, "task documents with quoted identity and an example");
  const branch = `knit/${basename(dependency.dir)}`;
  const unrelatedBranch = `knit/${basename(unrelated.dir)}`;
  git(root, "branch", branch);
  git(root, "branch", unrelatedBranch);
  rmSync(join(root, dependency.dir), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  const problem = refusedWithoutChanges(root, task, /主检出里找不到/);
  assert.ok(problem.includes(`任务分支：${branch}；在主检出里运行 git merge --no-edit '${branch}'`), problem);
  assert.equal(problem.includes(`任务分支：${unrelatedBranch}；`), false, problem);
  git(root, "config", "grep.patternType", "fixed");
  assert.equal(refusedWithoutChanges(root, task, /主检出里找不到/), problem);
});

[false, true].forEach((ignored) => test(`依赖真实交付但未合并时拒绝，合并后 Worktree 拿到代码（任务目录${ignored ? "被忽略" : "未入库"}）`, (t) => {
  const root = runProject(t);
  writeFileSync(join(root, ".gitignore"), `.knit/.runtime/\n${ignored ? ".knit/tasks/\n" : ""}`);
  commitAll(root, "ignore runtime and optional task files");
  const dependency = readyTask(root, { verification: "self" });
  const task = readyTask(root, { dependsOn: [dependency.id] });
  const dispatched = prepare(root, dependency.id);
  assert.deepEqual(dispatched.problems, []);
  const worktree = dispatched.run.worktree;
  writeFileSync(join(worktree.path, "dependency.txt"), "delivered dependency code\n");
  assert.deepEqual(finishRun({ agents, root, taskId: dependency.id, runId: dispatched.run.id, workflow: workflowOf(root), verdict: null, failure: null, sessionFile: null }), []);
  assert.deepEqual(closeTask(root, dependency.id, { result: "实现已验证", paths: [] }), { kind: "done", title: "加问候语" });
  const message = join(project(t), "message.txt");
  writeFileSync(message, "feat: dependency\n");
  const delivered = deliverTask(realpathSync(root), dependency.id, { authorization: "user:delivery", messageFile: message });
  assert.equal(delivered.kind, "delivered");
  const archive = archiveDirOf(dependency);
  assert.equal(existsSync(join(root, dependency.dir)), false);
  assert.equal(existsSync(join(root, archive)), ignored);
  assert.match(readFileSync(join(ignored ? root : worktree.path, archive, "task.md"), "utf8"), /^status: delivered$/m);
  assert.equal(existsSync(join(root, "dependency.txt")), false);
  const history = writeArchiveHistory(root, documentOf(root, task));
  const unrelatedRecord = join(history.at(-1), "record.json");
  rmSync(unrelatedRecord);
  mkdirSync(unrelatedRecord);
  // 其它任务分支可以带着这份归档；任务身份要对应它自己的目录名和分支。
  git(root, "branch", "knit/unrelated", worktree.branch);
  const problem = refusedWithoutChanges(root, task, /还没有合并/);
  assert.ok(problem.includes(dependency.id), problem);
  assert.ok(problem.includes(`git merge --no-edit '${worktree.branch}'`), problem);
  assert.equal(problem.includes("knit/unrelated"), false);
  if (!ignored) {
    assert.equal(findTask(root, dependency.id).storeRoot, worktree.path);
    assert.deepEqual(prepare(root, dependency.id), {
      run: null, problems: [`没有任务 ${dependency.id}；用 knit task list 查看现有任务`],
    });
    assert.match(problem, /可能.*已经.*交付.*还没有合并/);
    assert.match(problem, /不存在/);
  }

  // 检查的是当前分支的 HEAD，并且普通的非快进合并也算已合并。
  git(root, "checkout", "-qb", "dependency-target");
  writeFileSync(join(root, "target.txt"), "current branch advanced\n");
  git(root, "add", "target.txt");
  git(root, "commit", "-qm", "advance target", "--only", "--", "target.txt");
  git(root, "merge", "--no-edit", worktree.branch);
  assert.equal(git(root, "log", "-1", "--format=%P").split(" ").length, 2);
  const accepted = prepare(root, task.id);
  assert.deepEqual(accepted.problems, []);
  assert.equal(readFileSync(join(accepted.run.worktree.path, "dependency.txt"), "utf8"), "delivered dependency code\n");
  assert.equal(readFileSync(join(accepted.run.worktree.path, "target.txt"), "utf8"), "current branch advanced\n");
  assert.equal(JSON.parse(taskFiles(root, task)[1]).runs.length, 1);

  git(root, "worktree", "remove", worktree.path);
  git(root, "branch", "-d", worktree.branch);
  const later = readyTask(root, { dependsOn: [dependency.id] });
  const withoutBranch = prepare(root, later.id);
  assert.deepEqual(withoutBranch.problems, []);
  assert.equal(readFileSync(join(withoutBranch.run.worktree.path, "dependency.txt"), "utf8"), "delivered dependency code\n");
}));

test("主会话直接完成不检查依赖，直接交付且归档的依赖可以派发", (t) => {
  const root = runProject(t);
  writeFileSync(join(root, ".gitignore"), ".knit/.runtime/\n");
  commitAll(root, "ignore runtime");
  const unfinished = readyTask(root);
  const dependency = readyTask(root, { verification: "self", dependsOn: [unfinished.id] });
  const task = readyTask(root, { dependsOn: [dependency.id] });
  writeFileSync(join(root, "dependency.txt"), "main session code\n");
  assert.deepEqual(closeTask(root, dependency.id, { result: "主会话完成", paths: ["dependency.txt"] }), { kind: "done", title: "加问候语" });
  const message = join(project(t), "message.txt");
  writeFileSync(message, "feat: main session dependency\n");
  const delivered = deliverTask(realpathSync(root), dependency.id, { authorization: "user:delivery", messageFile: message });
  assert.equal(delivered.kind, "delivered");
  assert.match(readFileSync(join(root, archiveDirOf(dependency), "task.md"), "utf8"), /^status: delivered$/m);
  assert.equal(git(root, "branch", "--list", `knit/${basename(dependency.dir)}`), "");
  const accepted = prepare(root, task.id);
  assert.deepEqual(accepted.problems, []);
  assert.equal(readFileSync(join(accepted.run.worktree.path, "dependency.txt"), "utf8"), "main session code\n");
});

/** 准备下一次执行并把它记成结束；返回这次执行的 id。 */
function runOnce(dir, task, stage, { verdict = null, failure = null } = {}) {
  const { run, problems } = prepare(dir, task.id);
  assert.deepEqual(problems, []);
  assert.equal(run.stage.id, stage);
  const finished = finishRun({
    agents,
    root: dir,
    taskId: task.id,
    runId: run.id,
    workflow: workflowOf(dir),
    verdict,
    failure,
    sessionFile: null,
  });
  assert.deepEqual(finished, []);
  return run.id;
}

/**
 * 实现环节的 maxVisits 是 1；任务做过实现、审查（changes_requested）、一次失败的实现、
 * 实现、审查（changes_requested）。返回项目目录、任务、到上限时该给出的那一组行。
 */
function atLimit(t) {
  const dir = runProject(t);
  const file = join(dir, ".knit/workflow.yaml");
  writeFileSync(file, readFileSync(file, "utf8").replace("    name: 实现\n", "    name: 实现\n    maxVisits: 1\n"));
  commitAll(dir, "limit");
  assert.equal(workflowOf(dir).stages.implement.maxVisits, 1);
  const task = readyTask(dir);
  const runs = [
    ["实现", runOnce(dir, task, "implement"), ""],
    ["审查", runOnce(dir, task, "review", { verdict: "changes_requested" }), "changes_requested"],
  ];
  const failed = runOnce(dir, task, "implement", { failure: "执行者中途退出" });
  runs.push(
    ["实现", runOnce(dir, task, "implement"), ""],
    ["审查", runOnce(dir, task, "review", { verdict: "changes_requested" }), "changes_requested"],
  );
  const notice = [
    "实现环节已经进入 2 次，到了上限，不再派发。各轮的报告：",
    ...runs.map(([name, id, verdict]) => `  ${name}（${id}）${verdict}：${RUNS_DIR}/${id}/report.md`),
    "可以走的路：",
    `  1. 主会话直接修，改完运行 knit task close ${task.id} --result <总结> --paths <改动的文件>`,
    "  2. 拆成更小的任务",
    `  3. 需求本身有问题就改需求，再运行 knit task ready ${task.id}；进入次数从头数`,
    `  4. 用户决定带理由接受：knit task close ${task.id} --result <总结> --reason <理由>`,
  ];
  assert.equal(notice.some((line) => line.includes(failed)), false);
  return { dir, task, notice };
}

test("到返工上限后派发和状态列出四条路，重新确认需求恢复派发", (t) => {
  const { dir, task, notice } = atLimit(t);
  const before = readdirSync(join(dir, RUNS_DIR)).sort();

  const refused = knit(dir, "run", "start", task.id);

  assert.equal(refused.code, 1);
  assert.equal(refused.stdout, "");
  assert.equal(refused.stderr, notice.map((line) => `${line}\n`).join(""));
  assert.equal(notice.length, 10);
  assert.deepEqual(readdirSync(join(dir, RUNS_DIR)).sort(), before);
  assert.equal(before.length, 5);

  const status = () => {
    const stored = findTask(dir, task.id);
    return statusLines(buildTaskStatus(dir, task.dir, workflowOf(dir), stored.document, stored.record));
  };
  assert.ok(status().join("\n").endsWith(`改动文件: 0 个\nAgent: pi\n下一步: ${notice.join("\n")}`));

  const file = join(dir, task.dir, "task.md");
  writeFileSync(file, readFileSync(file, "utf8").replace("加一个问候语。", "加一个问候语，带上名字。"));

  assert.equal(confirmTask(dir, task.id).kind, "ready");
  assert.equal(status().at(-1), `下一步: 派发实现环节（knit run start ${task.id}）`);
  const { run, problems } = prepare(dir, task.id);
  assert.deepEqual(problems, []);
  assert.equal(run.stage.id, "implement");
  assert.ok(existsSync(join(dir, run.dir, "message.md")));
});

test("派发准备返回受保护路径与重复自动注入资料的非阻断提示", (t) => {
  const dir = runProject(t);
  mkdirSync(join(dir, ".knit/standards"), { recursive: true });
  writeFileSync(join(dir, "AGENTS.md"), "# 根说明\n");
  writeFileSync(join(dir, ".knit/standards/development.md"), "---\ntitle: 开发规范\nstages: [implement, review]\n---\n\n规则\n");
  commitAll(dir, "add agents and development standard");
  const task = readyTask(dir, { verification: "self" });
  const file = join(dir, task.dir, "task.md");
  writeFileSync(file, readFileSync(file, "utf8").replace(
    "## 目标与范围\n\n加一个问候语。",
    "## 目标与范围\n\n顺手修改 `.knit/standards/development.md`。",
  ) + "\n- `AGENTS.md` — 重复引用\n- `.knit/standards/development.md` — 重复引用\n");
  assert.equal(confirmTask(dir, task.id).kind, "ready");

  const prepared = prepare(dir, task.id);
  assert.deepEqual(prepared.problems, []);
  assert.equal(prepared.run.stage.id, "implement");
  assert.equal(prepared.warnings.length, 2);
  assert.match(prepared.warnings[0], /受保护路径（\.knit\/standards\/development\.md）/);
  assert.match(prepared.warnings[1], /会自动注入的文件（AGENTS\.md、\.knit\/standards\/development\.md）/);
  assert.equal(readFileSync(join(dir, prepared.run.dir, "message.md"), "utf8").includes('<material path="AGENTS.md">'), false);
});

test("多执行器同环节重派隔离其他并行成员报告，跨环节交接保持不变", (t) => {
  const dir = runProject(t);
  const workflow = parseWorkflow([
    "version: 1",
    "model: fake/model",
    "workflows: {feature: {stages: [implement, review]}}",
    "stages:",
    "  implement:",
    "    name: 实现",
    "    prompt: .knit/agents/implement.md",
    "    resume: true",
    "  review:",
    "    name: 审查",
    "    prompt: .knit/agents/review.md",
    "    resume: true",
    "    tools: [read, exec]",
    "    executors:",
    "      - id: pi-review",
    "        agent: pi",
    "      - id: agy-review",
    "        agent: pi",
    "    report: {verdict: [pass, changes_requested, blocked]}",
    "    onVerdict: {changes_requested: implement, blocked: review}",
    "",
  ].join("\n")).workflow;
  const task = readyTask(dir);
  const config = loadConfig(dir).config;
  const prep = (extra = {}) => {
    const res = prepareRun({ root: dir, taskId: task.id, workflow, config, model: null, ...extra });
    assert.deepEqual(res.problems, []);
    return res;
  };
  const settle = (run, { verdict = null, failure = null, report = null, resumeId = null } = {}) => {
    if (report !== null) writeFileSync(join(dir, run.dir, "report.md"), report);
    assert.deepEqual(finishRun({ agents, root: dir, taskId: task.id, runId: run.id, workflow, verdict, failure, sessionFile: resumeId, resumeId }), []);
  };

  // 1. 完成 implement R1
  const impl1 = prep().run;
  settle(impl1, { report: "IMPL-R1-REPORT\n", resumeId: join(dir, impl1.dir, "impl1.jsonl") });

  // 2. 第 1 批并行 review：pi-review pass，agy-review 失败
  const rev1 = prep().runs;
  const [pi1, agy1] = rev1;
  settle(pi1, { verdict: "pass", report: "PI-REV1-PASS-BODY\n", resumeId: join(dir, pi1.dir, "pi1.jsonl") });
  settle(agy1, { failure: "启动超时", report: "AGY-REV1-FAIL-BODY\n", resumeId: join(dir, agy1.dir, "agy1.jsonl") });

  // 场景 1：加 --fresh 同环节重派 review，每位成员只见 impl1 与自己上次报告，不见对手报告
  const rev2 = prep({ fresh: true, stage: "review", instruction: "重新独立审查" }).runs;
  const [pi2, agy2] = rev2;
  const pi2Msg = readFileSync(join(dir, pi2.dir, "message.md"), "utf8");
  const agy2Msg = readFileSync(join(dir, agy2.dir, "message.md"), "utf8");
  assert.match(pi2Msg, /<previous-report stage="implement"[\s\S]*IMPL-R1-REPORT/);
  assert.match(pi2Msg, /<own-last-report stage="review"[\s\S]*PI-REV1-PASS-BODY/);
  assert.equal(pi2Msg.includes(agy1.id), false);
  assert.equal(pi2Msg.includes("AGY-REV1-FAIL-BODY"), false);
  assert.equal(pi2Msg.includes("启动超时"), false);
  assert.match(agy2Msg, /<previous-report stage="implement"[\s\S]*IMPL-R1-REPORT/);
  assert.match(agy2Msg, /<own-last-report stage="review"[\s\S]*AGY-REV1-FAIL-BODY/);
  assert.equal(agy2Msg.includes(pi1.id), false);
  assert.equal(agy2Msg.includes("PI-REV1-PASS-BODY"), false);
  assert.equal(agy2Msg.includes('verdict="pass"'), false);

  // 结算 rev2：pi-review blocked，agy-review pass
  settle(pi2, { verdict: "blocked", report: "PI-REV2-BLOCKED-BODY\n", resumeId: join(dir, pi2.dir, "pi2.jsonl") });
  settle(agy2, { verdict: "pass", report: "AGY-REV2-PASS-BODY\n", resumeId: join(dir, agy2.dir, "agy2.jsonl") });

  // 场景 2：开启 resume 同环节续聊重派 review，resume-message.md 不含其他并行成员路径或结论
  const rev3 = prep({ stage: "review", instruction: "补充条件后继续审查" }).runs;
  const [pi3, agy3] = rev3;
  const pi3Resume = readFileSync(join(dir, pi3.dir, "resume-message.md"), "utf8");
  const agy3Resume = readFileSync(join(dir, agy3.dir, "resume-message.md"), "utf8");
  assert.match(pi3Resume, /<main-instruction>\n补充条件后继续审查/);
  assert.equal(pi3Resume.includes(agy2.id), false);
  assert.equal(pi3Resume.includes("agy-review"), false);
  assert.equal(pi3Resume.includes("（pass）"), false);
  assert.match(agy3Resume, /<main-instruction>\n补充条件后继续审查/);
  assert.equal(agy3Resume.includes(pi2.id), false);
  assert.equal(agy3Resume.includes("pi-review"), false);
  assert.equal(agy3Resume.includes("（blocked）"), false);

  // 结算 rev3：pi-review pass，agy-review changes_requested
  settle(pi3, { verdict: "pass", report: "PI-REV3-PASS-BODY\n", resumeId: join(dir, pi3.dir, "pi3.jsonl") });
  settle(agy3, { verdict: "changes_requested", report: "AGY-REV3-CHANGES-BODY\n", resumeId: join(dir, agy3.dir, "agy3.jsonl") });

  // 场景 3：打回 implement 返工时，implement 的 message.md 与 resume-message.md 均收到全员审查报告
  const impl2 = prep({ instruction: "修复 agy-review 提出的问题" }).run;
  assert.equal(impl2.stage.id, "implement");
  const impl2Msg = readFileSync(join(dir, impl2.dir, "message.md"), "utf8");
  const impl2Resume = readFileSync(join(dir, impl2.dir, "resume-message.md"), "utf8");
  assert.match(impl2Msg, /PI-REV3-PASS-BODY/);
  assert.match(impl2Msg, /AGY-REV3-CHANGES-BODY/);
  assert.ok(impl2Resume.includes(pi3.id) && impl2Resume.includes(agy3.id));
  settle(impl2, { report: "IMPL-R2-REPORT\n", resumeId: join(dir, impl2.dir, "impl2.jsonl") });

  // 场景 4：implement R2 完成后再次进入并行 review，每位成员只见 impl2 与自己上次的 review 报告
  const rev4 = prep({ fresh: true }).runs;
  const [pi4, agy4] = rev4;
  const pi4Msg = readFileSync(join(dir, pi4.dir, "message.md"), "utf8");
  const agy4Msg = readFileSync(join(dir, agy4.dir, "message.md"), "utf8");
  assert.match(pi4Msg, /<previous-report stage="implement"[\s\S]*IMPL-R2-REPORT/);
  assert.match(pi4Msg, /<own-last-report stage="review"[\s\S]*PI-REV3-PASS-BODY/);
  assert.equal(pi4Msg.includes("AGY-REV3-CHANGES-BODY"), false);
  assert.match(agy4Msg, /<previous-report stage="implement"[\s\S]*IMPL-R2-REPORT/);
  assert.match(agy4Msg, /<own-last-report stage="review"[\s\S]*AGY-REV3-CHANGES-BODY/);
  assert.equal(agy4Msg.includes("PI-REV3-PASS-BODY"), false);
});

test("并行审查批次单成员补跑挂回原 batchId、守卫前提条件且不额外消耗 maxVisits", (t) => {
  const dir = runProject(t);
  const workflowSource = [
    "version: 1",
    "model: fake/model",
    "workflows: {feature: {stages: [implement, review]}}",
    "stages:",
    "  implement:",
    "    name: 实现",
    "    prompt: .knit/agents/implement.md",
    "  review:",
    "    name: 审查",
    "    prompt: .knit/agents/review.md",
    "    maxVisits: 1",
    "    tools: [read, exec]",
    "    executors:",
    "      - id: pi-review",
    "        agent: pi",
    "      - id: agy-review",
    "        agent: pi",
    "    report: {verdict: [pass, changes_requested, blocked]}",
    "    onVerdict: {changes_requested: implement, blocked: review}",
    "",
  ].join("\n");
  writeFileSync(join(dir, ".knit/workflow.yaml"), workflowSource);
  commitAll(dir, "parallel review workflow");
  const workflow = parseWorkflow(workflowSource).workflow;
  const config = loadConfig(dir).config;
  const route = workflow.workflows.feature;
  const prep = (task, extra = {}) => prepareRun({ root: dir, taskId: task.id, workflow, config, model: null, ...extra });
  const settle = (task, run, { verdict = null, failure = null, report = null } = {}) => {
    if (report !== null) writeFileSync(join(dir, run.dir, "report.md"), report);
    assert.deepEqual(finishRun({ agents, root: dir, taskId: task.id, runId: run.id, workflow, verdict, failure, sessionFile: null }), []);
  };

  // 场景 1 + 6：成员 A pass、成员 B 失败，非法参数被拒，合法单成员补跑挂回原 batchId 并汇合通过
  {
    const task = readyTask(dir);
    // 非 arbitrate 状态下传入 --executor 被拒
    const earlyRefuse = prep(task, { executors: ["agy-review"] });
    assert.equal(earlyRefuse.run, null);
    assert.match(earlyRefuse.problems.join("\n"), /等待主会话裁决时可以指定 --executor/);
    assert.deepEqual(recordOf(dir, task).runs, []);

    const impl = prep(task).run;
    settle(task, impl, { report: "IMPL-OK\n" });
    const [pi1, agy1] = prep(task).runs;
    settle(task, pi1, { verdict: "pass", report: "PI-PASS\n" });
    settle(task, agy1, { failure: "启动超时" });
    const originBatchId = recordOf(dir, task).runs.find((r) => r.id === pi1.id).batchId;
    assert.ok(originBatchId);

    const step = nextStep(route, "independent", recordOf(dir, task));
    assert.equal(step.kind, "arbitrate");
    assert.match(arbitrationNotice(task.id, step).join("\n"), new RegExp(`--executor agy-review`));

    // 非法 --executor 参数被拒且不创建运行目录或修改记录
    const runsBefore = recordOf(dir, task).runs.length;
    const dirsBefore = runDirs(dir).sort();
    for (const [opts, pattern] of [
      [{ executors: [] }, /不能为空/],
      [{ executors: ["agy-review", "agy-review"] }, /重复/],
      [{ executors: ["unknown"] }, /没有执行器 unknown/],
      [{ executors: ["pi-review"] }, /已通过（pass）/],
      [{ executors: ["agy-review"], stage: "implement" }, /只能针对原并行环节 review/],
    ]) {
      const bad = prep(task, opts);
      assert.equal(bad.run, null, JSON.stringify(opts));
      assert.match(bad.problems.join("\n"), pattern);
    }
    assert.equal(recordOf(dir, task).runs.length, runsBefore);
    assert.deepEqual(runDirs(dir).sort(), dirsBefore);

    // 省略 --stage 与 --instruction 仅补跑 agy-review
    const retry = prep(task, { executors: ["agy-review"] });
    assert.deepEqual(retry.problems, []);
    assert.equal(retry.runs.length, 1);
    assert.equal(retry.run.executor, "agy-review");
    assert.equal(retry.run.stage.id, "review");
    const recRunning = recordOf(dir, task);
    assert.equal(recRunning.runs.at(-1).batchId, originBatchId);
    assert.equal(nextStep(route, "independent", recRunning).kind, "running");
    const retryMsg = readFileSync(join(dir, retry.run.dir, "message.md"), "utf8");
    assert.equal(retryMsg.includes("PI-PASS"), false);

    // 补跑通过后，整批汇合通过进入 close，lastPassedReview 返回最新 pass，stageEntries 仍为 1
    settle(task, retry.run, { verdict: "pass", report: "AGY-PASS\n" });
    const recDone = recordOf(dir, task);
    assert.equal(nextStep(route, "independent", recDone).kind, "close");
    assert.equal(lastPassedReview(recDone)?.id, retry.run.id);
    assert.equal(stageEntries(recDone, "review"), 1);
    const status = buildTaskStatus(dir, task.dir, workflow, documentOf(dir, task), recDone);
    assert.equal(status.members.length, 2);
    assert.deepEqual(status.members.map((m) => [m.run.executor, m.run.id, m.run.verdict]), [
      ["pi-review", pi1.id, "pass"],
      ["agy-review", retry.run.id, "pass"],
    ]);
  }

  // 场景 2 + 3：成员 B 为 blocked 时支持携 instruction 单独补跑；不传 --executor 保持整批重派
  {
    const task = readyTask(dir);
    const impl = prep(task).run;
    settle(task, impl, { report: "IMPL-2\n" });
    const [pi1, agy1] = prep(task).runs;
    settle(task, agy1, { verdict: "pass", report: "AGY-SECRET-PASS\n" });
    settle(task, pi1, { verdict: "blocked", report: "PI-BLOCKED-1\n" });
    const originBatchId = recordOf(dir, task).runs.find((r) => r.id === agy1.id).batchId;

    const retry = prep(task, { executors: ["pi-review"], instruction: "已补齐测试环境，请继续" });
    assert.deepEqual(retry.problems, []);
    assert.equal(retry.runs.length, 1);
    assert.equal(retry.run.executor, "pi-review");
    assert.equal(recordOf(dir, task).runs.at(-1).batchId, originBatchId);
    const msg = readFileSync(join(dir, retry.run.dir, "message.md"), "utf8");
    assert.match(msg, /已补齐测试环境，请继续/);
    assert.equal(msg.includes("AGY-SECRET-PASS"), false);

    // 若再次 blocked，仍回 arbitrate 且 reports 展示 pi-review 最新一次与 agy-review 既有 pass
    settle(task, retry.run, { verdict: "blocked", report: "PI-BLOCKED-2\n" });
    const step = nextStep(route, "independent", recordOf(dir, task));
    assert.equal(step.kind, "arbitrate");
    assert.deepEqual(step.reports.map(({ run }) => [run.executor, run.id, run.verdict]), [
      ["pi-review", retry.run.id, "blocked"],
      ["agy-review", agy1.id, "pass"],
    ]);

    // 不传 --executor 时整批重派，生成新 batchId 并派发全员
    const full = prep(task, { stage: "review", instruction: "整批重新审查" });
    assert.deepEqual(full.problems, []);
    assert.equal(full.runs.length, 2);
    assert.notEqual(recordOf(dir, task).runs.at(-1).batchId, originBatchId);
  }

  // 场景 4：原批次存在 changes_requested 时拒绝单成员补跑
  {
    const task = readyTask(dir);
    const impl = prep(task).run;
    settle(task, impl, { report: "IMPL-3\n" });
    const [pi1, agy1] = prep(task).runs;
    settle(task, pi1, { verdict: "pass", report: "PI-PASS\n" });
    settle(task, agy1, { verdict: "changes_requested", report: "AGY-CR\n" });
    const refused = prep(task, { executors: ["agy-review"] });
    assert.equal(refused.run, null);
    assert.match(refused.problems.join("\n"), /changes_requested.*不能单成员补跑/);
  }

  // 场景 5：工作区相对既有 pass 的 after.json 变化或缺少 after.json 时拒绝单成员补跑
  {
    const task = readyTask(dir);
    const impl = prep(task).run;
    settle(task, impl, { report: "IMPL-4\n" });
    const [pi1, agy1] = prep(task).runs;
    settle(task, pi1, { verdict: "pass", report: "PI-PASS\n" });
    settle(task, agy1, { failure: "超时" });

    // 文件修改后拒绝
    writeFileSync(join(worktreeOf(dir, task), "dirty.txt"), "changed\n");
    const dirtyRefused = prep(task, { executors: ["agy-review"] });
    assert.equal(dirtyRefused.run, null);
    assert.match(dirtyRefused.problems.join("\n"), /审查快照已发生变化.*整批重审/);
    rmSync(join(worktreeOf(dir, task), "dirty.txt"));

    // after.json 缺失后拒绝
    rmSync(join(dir, pi1.dir, "after.json"));
    const missingRefused = prep(task, { executors: ["agy-review"] });
    assert.equal(missingRefused.run, null);
    assert.match(missingRefused.problems.join("\n"), /缺少有效的审查快照.*after\.json/);
  }
});
