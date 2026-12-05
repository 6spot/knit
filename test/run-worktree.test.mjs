import { RUNS_DIR } from "../dist/contracts/task.js";
import { taskRunLockHeld } from "../dist/application/run-lock.js";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import { initProject } from "../dist/application/init.js";
import { loadConfig } from "../dist/application/project-config.js";
import { processIdentities } from "../dist/infrastructure/process.js";
import { executeRun } from "../dist/application/run-execute.js";
import { finishRun } from "../dist/application/run-finish.js";
import { prepareRun } from "../dist/application/run-prepare.js";
import { buildSessionContext, contextLines, statusLines } from "../dist/application/session-context.js";
import { closeTask, readyTask as confirmTask } from "../dist/application/task-lifecycle.js";
import { parseWorkflow } from "../dist/domain/workflow.js";
import { knit, project } from "./helpers/cli.mjs";
import { commitAll, git } from "./helpers/git.mjs";
import { agents, nodeCommand, readyTask, runProject, setupConfig } from "./helpers/run.mjs";

const workflowOf = (root) => parseWorkflow(readFileSync(join(root, ".knit/workflow.yaml"), "utf8")).workflow;
const expectedWorktree = (root, task) => join(process.env.KNIT_HOME, "worktrees",
  `${basename(realpathSync(root))}-${createHash("sha256").update(realpathSync(root)).digest("hex").slice(0, 8)}`, basename(task.dir));
const branchOf = (task) => `knit/${basename(task.dir)}`;
const filesOf = (root, task) => ["task.md", "record.json"].map((file) => readFileSync(join(root, task.dir, file), "utf8"));
const lastRun = (root, task) => JSON.parse(filesOf(root, task)[1]).runs.at(-1);
const prepare = (root, task, extra = {}) => prepareRun({ root, taskId: task.id, workflow: workflowOf(root), config: loadConfig(root).config, model: null, ...extra });
const finish = (root, task, run) => finishRun({ agents, root, taskId: task.id, runId: run.id, workflow: workflowOf(root), verdict: null, failure: null, sessionFile: null });
function script(t, contents) {
  const file = join(process.env.KNIT_HOME, "pi-script.json");
  const previous = process.env.KNIT_FAKE_PI;
  process.env.KNIT_FAKE_PI = file;
  t.after(() => {
    if (previous === undefined) delete process.env.KNIT_FAKE_PI;
    if (previous !== undefined) process.env.KNIT_FAKE_PI = previous;
  });
  writeFileSync(file, JSON.stringify(contents));
}
const execute = (root, task, run) => executeRun({ root, taskId: task.id, runId: run.id, workflow: workflowOf(root), model: run.model, agents });

async function waitUntil(done) {
  const deadline = Date.now() + 10000;
  while (!done() && Date.now() < deadline) await sleep(20);
  assert.ok(done(), "执行者没有写出文件");
}

for (const [scenario, separateFiles, worktreeEnabled] of [
  ["共享检出只交付 A 的文件，保留 B 和用户的改动", true, false],
  ["共享检出交付同一文件里 A、B 和用户的完整修改", false, false],
  ["独立 Worktree 分别登记同一文件并只交付 A 的修改", false, true],
]) {
  test(scenario, async (t) => {
    const root = runProject(t);
    writeFileSync(join(root, ".knit/config.json"), JSON.stringify({ worktree: { enabled: worktreeEnabled, autoMerge: false } }));
    writeFileSync(join(root, "config.ts"), "// defaults\n");
    writeFileSync(join(root, "README.md"), "original\n");
    commitAll(root, "baseline");
    const pathA = separateFiles ? "a.ts" : "config.ts";
    const pathB = separateFiles ? "b.ts" : "config.ts";
    if (!worktreeEnabled && !separateFiles) writeFileSync(join(root, pathA), "// defaults\n// user\n");
    const a = readyTask(root, { verification: "self" });
    const b = readyTask(root, { verification: "self" });
    const runA = prepare(root, a);
    const runB = prepare(root, b);
    assert.deepEqual([runA.problems, runB.problems], [[], []]);
    const gate = join(process.env.KNIT_HOME, "finish-a");
    const change = (path, line) => ({
      commands: [[process.execPath, "-e", "require('node:fs').appendFileSync(process.argv[1], process.argv[2])", path, `${line}\n`]],
      texts: [worktreeEnabled ? "做完了。" : `\`\`\`json\n${JSON.stringify({ changedPaths: [path] })}\n\`\`\``],
    });
    script(t, { ...change(pathA, "const timeout = 10;"), waitFor: gate });
    const running = execute(root, a, runA.run);
    try {
      const file = join(runA.run.worktree.path, pathA);
      await waitUntil(() => existsSync(file) && readFileSync(file, "utf8").includes("timeout"));
      if (separateFiles) writeFileSync(join(root, "README.md"), "user edits\n");
      script(t, change(pathB, "const retries = 3;"));
      assert.deepEqual(await execute(root, b, runB.run), []);
    } finally {
      writeFileSync(gate, "done");
      assert.deepEqual(await running, []);
    }
    for (const [task, path] of [[a, pathA], [b, pathB]]) {
      const run = lastRun(root, task);
      assert.equal(run.failure, null);
      assert.deepEqual(run.changedPaths, [path]);
      assert.ok(knit(root, "task", "show", task.id).stdout.includes(`改动文件（1）:\n  ${path}\n`));
    }
    assert.equal(closeTask(root, a.id, { result: "已修改", paths: [] }).kind, "done");
    const preview = knit(root, "deliver", a.id, "--preview");
    assert.equal(preview.code, 0, preview.stderr);
    assert.ok(preview.stdout.includes(`提交的文件:\n  ${pathA}\n`));
    if (separateFiles) assert.doesNotMatch(preview.stdout, /^  (README\.md|b\.ts)$/m);
    const delivered = knit(root, "deliver", a.id, "--authorization", "测试用户同意交付 A", "--message", "交付 A");
    assert.equal(delivered.code, 0, delivered.stderr);
    const ref = worktreeEnabled ? branchOf(a) : "HEAD";
    assert.deepEqual(git(root, "show", "--format=", "--name-only", ref).split("\n").filter((p) => !p.startsWith(".knit/tasks/")), [pathA]);
    const expected = separateFiles ? "const timeout = 10;" : worktreeEnabled ? "// defaults\nconst timeout = 10;" : "// defaults\n// user\nconst timeout = 10;\nconst retries = 3;";
    assert.equal(git(root, "show", `${ref}:${pathA}`), expected);
    if (separateFiles) {
      assert.equal(readFileSync(join(root, pathB), "utf8"), "const retries = 3;\n");
      assert.equal(readFileSync(join(root, "README.md"), "utf8"), "user edits\n");
      assert.equal(git(root, "show", "HEAD:README.md"), "original");
    }
    if (worktreeEnabled) assert.equal(readFileSync(join(runB.run.worktree.path, pathB), "utf8"), "// defaults\nconst retries = 3;\n");
  });
}

test("共享检出省略或清空清单时仍检查完整差异中的受保护文件和 HEAD", (t) => {
  const root = runProject(t);
  writeFileSync(join(root, ".knit/config.json"), JSON.stringify({ worktree: { enabled: false } }));
  const role = ".knit/agents/implement.md";
  for (const [report, violation] of [["完成。", /改了受保护的文件/], ['```json\n{"changedPaths":[]}\n```', /HEAD 从/]]) {
    const task = readyTask(root);
    const { run, problems } = prepare(root, task);
    assert.deepEqual(problems, []);
    writeFileSync(join(root, RUNS_DIR, run.id, "report.md"), report);
    writeFileSync(join(root, "unclaimed.ts"), task.id);
    if (report.startsWith("```")) git(root, "commit", "--allow-empty", "-qm", "unreported commit");
    else writeFileSync(join(root, role), "edited role");
    assert.deepEqual(finish(root, task, run), []);
    assert.match(lastRun(root, task).failure, violation);
    assert.deepEqual(lastRun(root, task).changedPaths, []);
  }
});

test("执行者写入任务 Worktree；主检出分支和 HEAD 不变，记录相对路径", async (t) => {
  const root = runProject(t);
  const task = readyTask(root);
  const main = [git(root, "branch", "--show-current"), git(root, "rev-parse", "HEAD")];
  writeFileSync(join(root, "main-only.txt"), "尚未提交\n");
  writeFileSync(join(root, ".knit/agents/implement.md"), "主检出的当前角色\n");
  writeFileSync(join(root, ".knit/workflow.yaml"), readFileSync(join(root, ".knit/workflow.yaml"), "utf8").replace("fake/model", "fake/current-main"));
  mkdirSync(join(root, ".knit/standards"));
  writeFileSync(join(root, ".knit/standards/main.md"), "---\ntitle: 当前规范\nstages: [implement]\n---\n主检出的当前规范\n");
  writeFileSync(join(root, ".knit/config.json"), '{"handoff":{"fileBytes":16384,"totalBytes":65536}}');
  const { run, problems } = prepare(root, task);
  assert.deepEqual(problems, []);
  assert.equal(run.model, "fake/current-main");
  const system = readFileSync(join(root, RUNS_DIR, run.id, "system.md"), "utf8");
  assert.match(system, /主检出的当前角色/);
  assert.match(system, /主检出的当前规范/);
  script(t, { writes: [{ path: "src/a.txt", content: "worktree only\n" }] });
  assert.deepEqual(await execute(root, task, run), []);
  const worktree = expectedWorktree(root, task);
  assert.equal(readFileSync(join(worktree, "src/a.txt"), "utf8"), "worktree only\n");
  assert.equal(git(worktree, "branch", "--show-current"), branchOf(task));
  assert.equal(existsSync(join(root, "src/a.txt")), false);
  assert.deepEqual([git(root, "branch", "--show-current"), git(root, "rev-parse", "HEAD")], main);
  assert.equal(lastRun(root, task).failure, null);
  assert.deepEqual(lastRun(root, task).changedPaths, ["src/a.txt"]);
  assert.equal(existsSync(join(worktree, task.dir)), false);
  assert.equal(existsSync(join(worktree, RUNS_DIR)), false);
  assert.equal(existsSync(join(worktree, "main-only.txt")), false);
  assert.equal(existsSync(join(worktree, ".knit/config.json")), false);
  assert.equal(readFileSync(join(worktree, ".knit/agents/implement.md"), "utf8"), "你是实现环节的执行者。\n");
  assert.equal(readFileSync(join(root, "main-only.txt"), "utf8"), "尚未提交\n");
});

test("首次派发默认创建任务分支，已有执行按记录的位置续跑，缺失标记按当前配置派发", (t) => {
  for (const enabled of [true, undefined]) {
    const root = runProject(t);
    const config = join(root, ".knit/config.json");
    writeFileSync(config, JSON.stringify({ worktree: { enabled } }));
    const task = readyTask(root);
    const first = prepare(root, task);
    assert.deepEqual(first.problems, []);
    assert.equal(first.run.worktree.path, expectedWorktree(root, task));
    assert.equal(git(first.run.worktree.path, "branch", "--show-current"), branchOf(task));
    writeFileSync(join(first.run.worktree.path, "pending.txt"), "implementation");
    assert.deepEqual(finish(root, task, first.run), []);
    if (enabled === undefined) {
      const recordFile = join(root, task.dir, "record.json");
      const record = JSON.parse(readFileSync(recordFile));
      delete record.worktreeEnabled;
      writeFileSync(recordFile, JSON.stringify(record));
    }
    writeFileSync(config, '{"worktree":{"enabled":false}}');
    const review = prepare(root, task);
    assert.deepEqual(review.problems, []);
    assert.deepEqual(review.run.worktree, enabled ? first.run.worktree : { path: root, branch: git(root, "branch", "--show-current") });
    assert.equal(existsSync(join(review.run.worktree.path, "pending.txt")), enabled === true);
    assert.deepEqual(finish(root, task, review.run), []);
  }
});

test("执行期间主检出的受保护文件和无关文件不算执行者改动", async (t) => {
  const root = runProject(t);
  mkdirSync(join(root, ".knit/standards"));
  writeFileSync(join(root, ".knit/standards/a.md"), "---\ntitle: 规范\nstages: [implement]\n---\n原规范\n");
  commitAll(root, "standard");
  const task = readyTask(root);
  const { run } = prepare(root, task);
  const gate = join(process.env.KNIT_HOME, "go");
  script(t, { writes: [{ path: "src/a.txt", content: "worker\n" }], waitFor: gate });
  const execution = execute(root, task, run);
  await waitUntil(() => existsSync(join(expectedWorktree(root, task), "src/a.txt")) || existsSync(join(root, "src/a.txt")));
  writeFileSync(join(root, ".knit/standards/a.md"), "主会话修改\n");
  writeFileSync(join(root, "unrelated.txt"), "user\n");
  writeFileSync(gate, "");
  assert.deepEqual(await execution, []);
  assert.equal(lastRun(root, task).failure, null);
  assert.deepEqual(lastRun(root, task).changedPaths, ["src/a.txt"]);
});

test("复用 Worktree 前拒绝切偏分支和 detached HEAD，恢复后可以派发", (t) => {
  const root = runProject(t);
  const task = readyTask(root);
  const path = expectedWorktree(root, task);
  git(root, "worktree", "add", "-b", branchOf(task), path, "HEAD");
  const before = filesOf(root, task);
  for (const args of [["-c", "other"], ["--detach"]]) {
    git(path, "switch", ...args);
    const refused = prepare(root, task);
    assert.equal(refused.run, null);
    assert.ok(refused.problems.join("\n").includes(`git -C '${path}' switch '${branchOf(task)}'`));
    assert.deepEqual(filesOf(root, task), before);
  }
  git(path, "switch", branchOf(task));
  assert.deepEqual(prepare(root, task).problems, []);
});

test("下个环节和返工复用同一 Worktree，执行者看得到上轮文件", async (t) => {
  const root = runProject(t);
  const task = readyTask(root);
  const first = prepare(root, task).run;
  script(t, { writes: [{ path: "src/a.txt", content: "first\n" }] });
  assert.deepEqual(await execute(root, task, first), []);
  const second = prepare(root, task).run;
  assert.equal(second.stage.id, "review");
  script(t, { commands: [[process.execPath, "-e", 'require("node:fs").writeFileSync("seen.txt", require("node:fs").readFileSync("src/a.txt"))']], texts: ['```json\n{"verdict":"changes_requested"}\n```'] });
  assert.deepEqual(await execute(root, task, second), []);
  const worktree = expectedWorktree(root, task);
  assert.equal(readFileSync(join(worktree, "seen.txt"), "utf8"), "first\n");
  assert.equal(prepare(root, task).run.stage.id, "implement");
  assert.equal(git(root, "worktree", "list", "--porcelain").split("\n").filter((line) => line === `branch refs/heads/${branchOf(task)}`).length, 1);
});

test("目录删掉而分支还在时，prune 后按原任务分支重新检出", (t) => {
  const root = runProject(t);
  const task = readyTask(root);
  const first = prepare(root, task).run;
  assert.deepEqual(finish(root, task, first), []);
  const worktree = expectedWorktree(root, task);
  // 分支上已有提交的夹具模拟原分支进度；不改真实项目的历史。
  writeFileSync(join(worktree, "saved.txt"), "saved\n");
  commitAll(worktree, "saved progress");
  const head = git(worktree, "rev-parse", "HEAD");
  rmSync(worktree, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  assert.deepEqual(prepare(root, task).problems, []);
  assert.equal(git(worktree, "rev-parse", "HEAD"), head);
  assert.equal(readFileSync(join(worktree, "saved.txt"), "utf8"), "saved\n");
  assert.equal(git(root, "worktree", "list", "--porcelain").split("\n").filter((line) => line === `branch refs/heads/${branchOf(task)}`).length, 1);
});

test("其它派发条件没通过时不建 Worktree 或任务分支", (t) => {
  const root = runProject(t);
  const task = readyTask(root);
  const before = filesOf(root, task);
  assert.equal(prepare(root, task, { model: "invalid" }).run, null);
  rmSync(join(root, ".knit/agents/implement.md"));
  assert.equal(prepare(root, task).run, null);
  assert.equal(existsSync(expectedWorktree(root, task)), false);
  assert.deepEqual(filesOf(root, task), before);
  assert.equal(git(root, "branch", "--list", branchOf(task)), "");
});

test("Git 建 Worktree 失败时原样报错，不登记执行", (t) => {
  const root = runProject(t);
  const task = readyTask(root);
  const worktree = expectedWorktree(root, task);
  // 分支已在另一个目录检出：真实 Git 拒绝重复检出。
  const occupied = join(process.env.KNIT_HOME, "occupied");
  git(root, "worktree", "add", "-b", branchOf(task), occupied, "HEAD");
  const error = spawnSync("git", ["worktree", "add", worktree, branchOf(task)], { cwd: root, encoding: "utf8", env: { ...process.env, LC_ALL: "C" } }).stderr.trimEnd();
  const before = filesOf(root, task);
  const refused = prepare(root, task);
  assert.equal(refused.run, null);
  assert.deepEqual(refused.problems, [error]);
  assert.deepEqual(filesOf(root, task), before);
  assert.equal(existsSync(join(root, RUNS_DIR)), false);
});

test("预期位置被普通非空目录占用时保留原文件，Git 拒绝且不登记执行", (t) => {
  const root = runProject(t);
  const task = readyTask(root);
  const worktree = expectedWorktree(root, task);
  mkdirSync(worktree, { recursive: true });
  writeFileSync(join(worktree, "keep.txt"), "keep\n");
  const before = filesOf(root, task);
  const refused = prepare(root, task);
  assert.equal(refused.run, null);
  assert.match(refused.problems.join("\n"), /already exists/);
  assert.deepEqual(filesOf(root, task), before);
  assert.equal(readFileSync(join(worktree, "keep.txt"), "utf8"), "keep\n");
  assert.equal(existsSync(join(root, RUNS_DIR)), false);
});

test("没有提交的仓库拒绝派发并提示先提交一次", (t) => {
  const root = project(t);
  git(root, "init", "-q");
  initProject(root);
  const task = readyTask(root);
  const before = filesOf(root, task);
  const refused = prepare(root, task, { model: "fake/model" });
  assert.equal(refused.run, null);
  assert.match(refused.problems.join("\n"), /先提交一次/);
  assert.deepEqual(filesOf(root, task), before);
  assert.equal(existsSync(join(process.env.KNIT_HOME, "worktrees")), false);
  assert.equal(existsSync(join(root, RUNS_DIR)), false);
});

test("Worktree 定位解析主检出符号链接，状态和每轮上下文逐字稳定", (t) => {
  const root = runProject(t);
  const task = readyTask(root);
  const link = join(process.env.KNIT_HOME, "项目链接");
  symlinkSync(root, link, "dir");
  assert.deepEqual(prepare(link, task).problems, []);
  const line = `Worktree: ${expectedWorktree(root, task)}（${branchOf(task)}）`;
  const canonical = buildSessionContext(root, task.id);
  const linked = buildSessionContext(link, task.id);
  assert.equal(canonical.kind, "context");
  assert.equal(linked.kind, "context");
  assert.deepEqual(contextLines(linked), contextLines(canonical));
  const status = statusLines(canonical.task.status);
  assert.ok(status.includes(line));
  assert.deepEqual(statusLines(linked.task.status), status);
  assert.deepEqual(knit(link, "run", "status", task.id), { code: 0, stdout: `${status.join("\n")}\n`, stderr: "" });
  assert.deepEqual(knit(link, "context", task.id), { code: 0, stdout: `${contextLines(canonical).join("\n")}\n`, stderr: "" });
});

test("相对 KNIT_HOME 按主检出定位，快照、执行和状态使用同一绝对路径", async (t) => {
  const root = runProject(t);
  const task = readyTask(root);
  process.env.KNIT_HOME = realpathSync(process.env.KNIT_HOME);
  const worktree = expectedWorktree(root, task);
  script(t, { writes: [{ path: "src/a.txt", content: "relative home\n" }] });
  process.env.KNIT_HOME = relative(realpathSync(root), process.env.KNIT_HOME);

  const { run, problems } = prepare(root, task);
  assert.deepEqual(problems, []);
  assert.equal(run.worktree.path, worktree);
  assert.deepEqual(await execute(root, task, run), []);
  assert.equal(readFileSync(join(worktree, "src/a.txt"), "utf8"), "relative home\n");
  assert.equal(existsSync(join(root, "src/a.txt")), false);
  assert.equal(lastRun(root, task).failure, null);
  assert.deepEqual(lastRun(root, task).changedPaths, ["src/a.txt"]);
  const line = `Worktree: ${worktree}（${branchOf(task)}）`;
  const context = buildSessionContext(root, task.id);
  assert.equal(context.kind, "context");
  assert.ok(statusLines(context.task.status).includes(line));
  assert.ok(contextLines(context).includes(line));
});

test("已有 Worktree 无标记时重做 setup，成功后复用，列表变化时重新执行", (t) => {
  const root = runProject(t);
  const task = readyTask(root);
  const path = expectedWorktree(root, task);
  git(root, "worktree", "add", "-b", branchOf(task), path, "HEAD");
  setupConfig(root, ["echo run >> attempts; test -f ready"]);
  assert.match(prepare(root, task).problems.join("\n"), /准备命令失败/);
  writeFileSync(join(path, "ready"), "");
  const second = prepare(root, task).run;
  assert.equal(second.setupCommands, 1);
  assert.deepEqual(finish(root, task, second), []);
  setupConfig(root, ["echo changed >> attempts"]);
  const third = prepare(root, task).run;
  assert.equal(third.setupCommands, 1);
  assert.equal(readFileSync(join(path, "attempts"), "utf8"), "run\nrun\nchanged\n");
});

test("派发进程在 setup 中被杀后，原 Worktree 的下一次派发重新准备", async (t) => {
  const root = runProject(t);
  const task = readyTask(root);
  const tree = expectedWorktree(root, task);
  setupConfig(root, ["echo attempt >> attempts; if [ ! -f ready ]; then sleep 60 & echo $! > pid; echo waiting; wait; fi"]);
  const cli = fileURLToPath(new URL("../dist/cli/knit.js", import.meta.url));
  const child = spawn(process.execPath, [cli, "run", "start", task.id, "--dir", root], { stdio: ["ignore", "ignore", "pipe"] });
  const closed = once(child, "close");
  let progress = "";
  child.stderr.on("data", (chunk) => { progress += chunk; });
  try { await waitUntil(() => progress.includes("waiting")); }
  finally { child.kill("SIGKILL"); await closed; }
  assert.equal(taskRunLockHeld(root, task.id), false);
  assert.deepEqual(processIdentities([Number(readFileSync(join(tree, "pid")))]), new Map());
  writeFileSync(join(tree, "ready"), "");
  assert.equal(prepare(root, task).run.setupCommands, 1);
  assert.equal(readFileSync(join(tree, "attempts"), "utf8"), "attempt\nattempt\n");
});

test("setup 超时终止进程组、释放任务锁并回滚，可立即重新派发", (t) => {
  const root = runProject(t);
  const task = readyTask(root);
  const file = join(root, "child.pid");
  const command = `sleep 60 & echo $! > '${file}'; wait`;
  writeFileSync(join(root, ".knit/config.json"), JSON.stringify({ worktree: { setup: [command], setupTimeoutSeconds: 1 } }));
  assert.match(prepare(root, task).problems.join("\n"), /准备命令超时/);
  assert.deepEqual(processIdentities([Number(readFileSync(file))]), new Map());
  assert.equal(taskRunLockHeld(root, task.id), false);
  assert.equal(existsSync(expectedWorktree(root, task)), false);
  assert.equal(git(root, "branch", "--list", branchOf(task)), "");
  setupConfig(root, ["true"]);
  assert.deepEqual(prepare(root, task).problems, []);
});

test("目录丢失后重新运行准备命令，原分支提交和旧执行记录保留", (t) => {
  const root = runProject(t);
  const task = readyTask(root);
  const first = prepare(root, task).run;
  assert.deepEqual(finish(root, task, first), []);
  const worktree = expectedWorktree(root, task);
  writeFileSync(join(worktree, "saved.txt"), "original progress");
  commitAll(worktree, "saved progress");
  const head = git(worktree, "rev-parse", "HEAD");
  rmSync(worktree, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  setupConfig(root, [nodeCommand("require('node:fs').writeFileSync('rebuilt.txt', require('node:fs').readFileSync('saved.txt'))")]);
  const rebuilt = prepare(root, task);
  assert.deepEqual(rebuilt.problems, []);
  assert.equal(readFileSync(join(worktree, "rebuilt.txt"), "utf8"), "original progress");
  assert.equal(git(worktree, "rev-parse", "HEAD"), head);
  assert.equal(JSON.parse(filesOf(root, task)[1]).runs[0].id, first.id);
});

test("重建目录的准备命令失败时强制撤回新目录，但不删已有分支和旧执行记录", (t) => {
  const root = runProject(t);
  const task = readyTask(root);
  const first = prepare(root, task).run;
  assert.deepEqual(finish(root, task, first), []);
  const worktree = expectedWorktree(root, task);
  writeFileSync(join(worktree, "saved.txt"), "original progress");
  commitAll(worktree, "saved progress");
  const head = git(worktree, "rev-parse", "HEAD");
  rmSync(worktree, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  setupConfig(root, [nodeCommand("require('node:fs').writeFileSync('unfinished.txt', 'unfinished'); process.exit(24)")]);
  const before = filesOf(root, task);
  const refused = prepare(root, task);
  assert.equal(refused.run, null);
  assert.match(refused.problems.join("\n"), /退出码[：: ]+24/);
  assert.equal(existsSync(worktree), false);
  assert.equal(git(root, "rev-parse", branchOf(task)), head);
  assert.deepEqual(filesOf(root, task), before);
  assert.equal(existsSync(join(root, first.dir, "before.json")), true);
  setupConfig(root, [nodeCommand("require('node:fs').writeFileSync('ready.txt', 'ready')")]);
  assert.deepEqual(prepare(root, task).problems, []);
  assert.equal(git(worktree, "rev-parse", "HEAD"), head);
  assert.equal(readFileSync(join(worktree, "ready.txt"), "utf8"), "ready");
});

["需求没确认", "依赖没完成", "有执行在跑", "没有模型", "没有提交", "资料不存在", "资料没提交", "角色文件不存在"].forEach((reason) => {
  test(`准备命令不在其它拒绝条件下运行：${reason}`, (t) => {
    const root = reason === "没有提交" ? project(t) : runProject(t);
    if (reason === "没有提交") {
      git(root, "init", "-q");
      initProject(root);
    }
    const dependency = reason === "依赖没完成" ? readyTask(root) : null;
    const task = readyTask(root, reason === "依赖没完成" ? { dependsOn: [dependency.id] } : {});
    if (reason === "有执行在跑") assert.deepEqual(prepare(root, task).problems, []);
    if (reason === "需求没确认") {
      const path = join(root, task.dir, "task.md");
      writeFileSync(path, `${readFileSync(path, "utf8")}\n改过的需求\n`);
    }
    if (reason === "资料不存在" || reason === "资料没提交") {
      if (reason === "资料没提交") writeFileSync(join(root, "new-material.md"), "new material");
      const path = join(root, task.dir, "task.md");
      writeFileSync(path, `${readFileSync(path, "utf8")}\n- \`new-material.md\` — 资料\n`);
      assert.equal(confirmTask(root, task.id).kind, "ready");
    }
    if (reason === "角色文件不存在") rmSync(join(root, ".knit/agents/implement.md"));
    if (reason === "没有模型") {
      const provider = process.env.PI_PROVIDER;
      const model = process.env.PI_MODEL;
      delete process.env.PI_PROVIDER;
      delete process.env.PI_MODEL;
      t.after(() => {
        if (provider !== undefined) process.env.PI_PROVIDER = provider;
        if (model !== undefined) process.env.PI_MODEL = model;
      });
    }
    setupConfig(root, [nodeCommand("require('node:fs').writeFileSync(require('node:path').join(process.env.KNIT_HOME, 'setup-ran'), 'bad')")]);
    assert.notEqual(loadConfig(root).config, null);
    const before = filesOf(root, task);
    const trees = git(root, "worktree", "list", "--porcelain");
    const refused = prepare(root, task, {
      model: reason === "没有提交" ? "fake/model" : null,
      ...(reason === "没有模型" ? { workflow: { ...workflowOf(root), model: null } } : {}),
    });
    assert.equal(refused.run, null);
    assert.equal(existsSync(join(process.env.KNIT_HOME, "setup-ran")), false);
    assert.equal(existsSync(expectedWorktree(root, task)), reason === "有执行在跑");
    assert.equal(git(root, "branch", "--list", branchOf(task)), reason === "有执行在跑" ? `+ ${branchOf(task)}` : "");
    assert.equal(git(root, "worktree", "list", "--porcelain"), trees);
    assert.deepEqual(filesOf(root, task), before);
  });
});

test("主会话直接完成任务不建 Worktree", (t) => {
  const root = runProject(t);
  const task = readyTask(root, { verification: "self" });
  assert.equal(closeTask(root, task.id, { result: "直接完成", paths: [] }).kind, "done");
  assert.equal(existsSync(join(process.env.KNIT_HOME, "worktrees")), false);
  const context = buildSessionContext(root, task.id);
  assert.equal(context.kind, "context");
  assert.doesNotMatch(statusLines(context.task.status).join("\n"), /Worktree:/);
});
