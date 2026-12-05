import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { cancelTask, previewCancelTask } from "../dist/application/task-lifecycle.js";
import { withTaskRunLock } from "../dist/application/run-control.js";
import { writeRound } from "../dist/application/run-coordinator.js";
import { loadConfig } from "../dist/application/project-config.js";
import { finishRun } from "../dist/application/run-finish.js";
import { prepareRun } from "../dist/application/run-prepare.js";
import { archiveDirOf, findTask } from "../dist/application/task-store.js";
import { taskWorktree } from "../dist/application/worktree.js";
import { gitSync } from "../dist/infrastructure/process.js";
import { parseWorkflow } from "../dist/domain/workflow.js";
import { knit } from "./helpers/cli.mjs";
import { commitAll, git } from "./helpers/git.mjs";
import { agents, readyTask, runProject } from "./helpers/run.mjs";

function dispatch(root) {
  const task = readyTask(root, { verification: "self" });
  const workflow = parseWorkflow(readFileSync(join(root, ".knit/workflow.yaml"), "utf8")).workflow;
  const prepared = prepareRun({ root, taskId: task.id, workflow, config: loadConfig(root).config, model: null });
  assert.deepEqual(prepared.problems, []);
  assert.deepEqual(finishRun({ agents, root, taskId: task.id, runId: prepared.run.id, workflow, verdict: null, failure: null, sessionFile: null }), []);
  return { task, worktree: taskWorktree(root, task.dir) };
}

const gitState = (root) => [git(root, "worktree", "list", "--porcelain"), git(root, "branch", "--list", "knit/*")];
const mainHead = (root) => [git(root, "branch", "--show-current"), git(root, "rev-parse", "HEAD")];

function assertArchived(root, task) {
  const stored = findTask(root, task.id);
  assert.equal(stored.dir, archiveDirOf(task));
  assert.equal(stored.document.frontmatter.status, "cancelled");
  assert.match(readFileSync(join(root, archiveDirOf(task), "task.md"), "utf8"), /已取消：不做了/);
  assert.equal(git(root, "ls-files", "--", archiveDirOf(task)), "", "归档不提交");
}

function assertRemoved(root, worktree) {
  assert.equal(git(root, "worktree", "list", "--porcelain").split("\n").includes(`worktree ${join(realpathSync(dirname(worktree.path)), basename(worktree.path))}`), false);
  assert.equal(git(root, "branch", "--list", worktree.branch), "");
  assert.equal(existsSync(worktree.path), false, "Worktree 目录已删除");
}

test("取消真实派发且已结束的任务：强制丢弃各类改动，只删除自己的 Worktree 和分支", (t) => {
  const root = runProject(t);
  writeFileSync(join(root, "modified.txt"), "base\n");
  writeFileSync(join(root, "deleted.txt"), "base\n");
  writeFileSync(join(root, "renamed.txt"), "base\n");
  writeFileSync(join(root, ".gitignore"), "node_modules/\n");
  commitAll(root, "base files");
  const { task, worktree } = dispatch(root);
  const other = dispatch(root);
  writeFileSync(join(worktree.path, "checkpoint.txt"), "unmerged task commit\n");
  commitAll(worktree.path, "task checkpoint after execution ended");
  writeFileSync(join(worktree.path, "modified.txt"), "worker changes\n");
  rmSync(join(worktree.path, "deleted.txt"));
  renameSync(join(worktree.path, "renamed.txt"), join(worktree.path, "renamed\nnew.txt"));
  git(worktree.path, "add", "--", "renamed.txt", "renamed\nnew.txt");
  writeFileSync(join(worktree.path, "renamed.txt"), "untracked replacement\n");
  mkdirSync(join(worktree.path, "new-dir"));
  writeFileSync(join(worktree.path, "new-dir/one.txt"), "untracked\n");
  writeFileSync(join(worktree.path, "new-dir/two.txt"), "untracked\n");
  mkdirSync(join(worktree.path, "node_modules"));
  writeFileSync(join(worktree.path, "node_modules/ignored.txt"), "ignored\n");
  writeFileSync(join(other.worktree.path, "other.txt"), "must remain\n");
  const before = [mainHead(root), git(other.worktree.path, "status", "--porcelain"), git(root, "rev-parse", other.worktree.branch)];

  Array.from({ length: 6 }, (_, i) => writeFileSync(join(worktree.path, `zz-${i}`), "untracked"));
  const index = git(worktree.path, "rev-parse", "--path-format=absolute", "--git-path", "index");
  const snapshot = () => [gitState(root), mainHead(root), readFileSync(index),
    readFileSync(join(root, task.dir, "task.md")), readFileSync(join(root, task.dir, "record.json")),
    git(worktree.path, "--no-optional-locks", "status", "--porcelain", "-z", "-uall"),
    readFileSync(join(worktree.path, "modified.txt")), existsSync(join(root, archiveDirOf(task)))];
  const original = snapshot();
  const preview = JSON.parse(knit(root, "task", "cancel", task.id, "--preview", "--json").stdout);
  assert.deepEqual([preview.id, preview.title, preview.archiveDir, preview.worktree, preview.removeWorktree, preview.deleteBranch],
    [task.id, "加问候语", archiveDirOf(task), worktree, true, true]);
  assert.deepEqual(preview.discarded, { total: 12, staged: 2, unstaged: 2, deleted: 2, untracked: 9,
    paths: ["deleted.txt", "modified.txt", "renamed\nnew.txt", "renamed.txt", "new-dir/one.txt", "new-dir/two.txt", "zz-0", "zz-1", "zz-2", "zz-3"] });
  const text = knit(root, "task", "cancel", task.id, "--preview", "--reason", "不做了");
  assert.equal(text.code, 0, text.stderr);
  assert.match(text.stdout, /仅列前 10 个路径，共 12 个/);
  assert.deepEqual(snapshot(), original);
  const cancelled = cancelTask(root, task.id, { reason: "不做了" });

  assert.equal(cancelled.kind, "cancelled");
  assertArchived(root, task);
  assertRemoved(root, worktree);
  assert.equal(cancelled.archiveDir, archiveDirOf(task));
  assert.deepEqual(cancelled.cleanup, { kind: "removed", worktree, branch: "deleted", discardedFiles: 12 });
  assert.deepEqual([mainHead(root), git(other.worktree.path, "status", "--porcelain"), git(root, "rev-parse", other.worktree.branch)], before);
  assert.equal(readFileSync(join(other.worktree.path, "other.txt"), "utf8"), "must remain\n");
  assert.ok(git(root, "worktree", "list", "--porcelain").includes(other.worktree.path));
});

test("当前检出任务取消时保留与任务同名的用户分支及未提交改动", (t) => {
  const root = runProject(t);
  writeFileSync(join(root, ".knit/config.json"), '{"worktree":{"enabled":false}}');
  const { task, worktree } = dispatch(root);
  git(root, "switch", "-c", worktree.branch);
  writeFileSync(join(root, ".knit/config.json"), '{"worktree":{"enabled":true}}');
  writeFileSync(join(root, "user.txt"), "user changes");
  const before = gitState(root);
  const preview = previewCancelTask(root, task.id);
  assert.deepEqual([preview.projectCheckout.branch, preview.deleteBranch, preview.removeWorktree, preview.discarded.total], [worktree.branch, false, false, 0]);
  assert.match(knit(root, "task", "cancel", task.id, "--preview").stdout, /保留当前检出 .*及未提交改动/);
  const result = cancelTask(root, task.id, { reason: "不做了" });
  assert.equal(result.kind, "cancelled");
  assert.equal(result.cleanup, null);
  assertArchived(root, task);
  assert.deepEqual(gitState(root), before);
  assert.equal(readFileSync(join(root, "user.txt"), "utf8"), "user changes");
});

test("没有派发过的任务：取消输出逐字不变，Worktree 和分支列表不变", (t) => {
  const root = runProject(t);
  dispatch(root);
  const task = readyTask(root, { verification: "self" });
  const before = gitState(root);

  const preview = withTaskRunLock(root, task.id, 0, () => previewCancelTask(root, task.id), assert.fail);
  assert.deepEqual([preview.worktree, preview.deleteBranch, preview.removeWorktree, preview.discarded.total], [null, false, false, 0]);
  assert.deepEqual(knit(root, "task", "cancel", task.id, "--reason", "不做了"), {
    code: 0,
    stdout: `已取消 加问候语（${task.id}）\n${archiveDirOf(task)}\n`,
    stderr: "",
  });
  assertArchived(root, task);
  assert.deepEqual(gitState(root), before);
});

test("Worktree 被锁住时仍取消并归档，退出码 0，原样报告 Git 错误和保留位置", (t) => {
  const root = runProject(t);
  const { task, worktree } = dispatch(root);
  writeFileSync(join(worktree.path, "untracked.txt"), "must remain\n");
  git(root, "worktree", "lock", "--reason", "test lock", worktree.path);
  const before = gitState(root);
  const refused = gitSync(["worktree", "remove", "--force", worktree.path], root);
  assert.notEqual(refused.code, 0);

  const cancelled = knit(root, "task", "cancel", task.id, "--reason", "不做了");

  assert.equal(cancelled.code, 0, cancelled.stderr);
  assert.equal(cancelled.stderr, "");
  assertArchived(root, task);
  assert.ok(cancelled.stdout.includes((refused.stdout + refused.stderr).trimEnd()), cancelled.stdout);
  assert.ok(cancelled.stdout.includes(`Worktree 和分支保留: ${worktree.path}（${worktree.branch}）`), cancelled.stdout);
  assert.equal(cancelled.stdout.includes("已丢弃"), false);
  assert.equal(cancelled.stdout.includes("已删除"), false);
  assert.deepEqual(gitState(root), before);
  assert.equal(readFileSync(join(worktree.path, "untracked.txt"), "utf8"), "must remain\n");
});

test("Worktree 缺少 .git 时取消会 prune 登记并删除分支，保留目录中的文件", (t) => {
  const root = runProject(t);
  const { task, worktree } = dispatch(root);
  rmSync(join(worktree.path, ".git"));
  writeFileSync(join(worktree.path, "keep"), "user file");
  const cancelled = cancelTask(root, task.id, { reason: "不做了" });
  assertArchived(root, task);
  assert.deepEqual(cancelled.cleanup, { kind: "pruned", worktree, branch: "deleted", discardedFiles: 0 });
  assert.ok(!git(root, "worktree", "list", "--porcelain").includes(worktree.path));
  assert.equal(git(root, "branch", "--list", worktree.branch), "");
  assert.equal(readFileSync(join(worktree.path, "keep"), "utf8"), "user file");
});

test("Worktree 目录已丢失时 prune 登记并强制删除任务分支，另一个 Worktree 保留", (t) => {
  const root = runProject(t);
  const { task, worktree } = dispatch(root);
  const other = dispatch(root);
  rmSync(worktree.path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  assert.ok(git(root, "worktree", "list", "--porcelain").includes(worktree.path));
  const before = [git(other.worktree.path, "status", "--porcelain"), git(root, "rev-parse", other.worktree.branch)];

  const cancelled = cancelTask(root, task.id, { reason: "不做了" });

  assert.equal(cancelled.kind, "cancelled");
  assertArchived(root, task);
  assertRemoved(root, worktree);
  assert.deepEqual(cancelled.cleanup, { kind: "pruned", worktree, branch: "deleted", discardedFiles: 0 });
  assert.deepEqual([git(other.worktree.path, "status", "--porcelain"), git(root, "rev-parse", other.worktree.branch)], before);
  assert.ok(git(root, "worktree", "list", "--porcelain").includes(other.worktree.path));
});

test("Worktree 已正常移除且仅剩任务分支时仍删除分支", (t) => {
  const root = runProject(t);
  const { task, worktree } = dispatch(root);
  git(root, "worktree", "remove", worktree.path);

  const cancelled = cancelTask(root, task.id, { reason: "不做了" });

  assert.equal(cancelled.kind, "cancelled");
  assertArchived(root, task);
  assertRemoved(root, worktree);
  assert.equal(cancelled.cleanup.branch, "deleted");
  assert.equal(cancelled.cleanup.discardedFiles, 0);
});

test("Worktree 已移除但任务分支在别处检出：仍取消，报告分支删除失败和主检出位置", (t) => {
  const root = runProject(t);
  const { task, worktree } = dispatch(root);
  const moved = `${worktree.path}-moved`;
  git(root, "worktree", "move", worktree.path, moved);
  writeFileSync(join(moved, "keep.txt"), "must remain\n");
  const before = gitState(root);
  const refused = gitSync(["branch", "-D", worktree.branch], root);
  assert.notEqual(refused.code, 0);

  const cancelled = cancelTask(root, task.id, { reason: "不做了" });

  assert.equal(cancelled.kind, "cancelled");
  assertArchived(root, task);
  assert.equal(cancelled.cleanup.error.trimEnd(), (refused.stdout + refused.stderr).trimEnd());
  assert.equal(cancelled.cleanup.branch, "retained");
  assert.deepEqual(cancelled.cleanup.worktree, worktree);
  assert.deepEqual(gitState(root), before);
  assert.equal(readFileSync(join(moved, "keep.txt"), "utf8"), "must remain\n");
});

test("取消发生版本冲突时不归档、不删除 Worktree 或分支", (t) => {
  const root = runProject(t);
  const { task, worktree } = dispatch(root);
  writeFileSync(join(worktree.path, "keep.txt"), "must remain\n");
  const file = join(root, task.dir, "task.md");
  const edited = `${readFileSync(file, "utf8")}\n用户同时编辑的一行\n`;
  const record = readFileSync(join(root, task.dir, "record.json"), "utf8");
  const before = gitState(root);
  const result = cancelTask(root, task.id, { get reason() {
    writeFileSync(file, edited);
    return "不做了";
  } });
  assert.equal(result.kind, "refused");
  assert.match(result.problems[0], /task\.md 在读入之后被改过，没有写入/);
  assert.equal(readFileSync(file, "utf8"), edited);
  assert.equal(readFileSync(join(root, task.dir, "record.json"), "utf8"), record);
  assert.equal(existsSync(join(root, archiveDirOf(task))), false);
  assert.deepEqual(gitState(root), before);
  assert.equal(readFileSync(join(worktree.path, "keep.txt"), "utf8"), "must remain\n");
});

test("执行还没结束时拒绝取消，Worktree、分支和未提交文件保留", (t) => {
  const root = runProject(t);
  const task = readyTask(root, { verification: "self" });
  const workflow = parseWorkflow(readFileSync(join(root, ".knit/workflow.yaml"), "utf8")).workflow;
  const prepared = prepareRun({ root, taskId: task.id, workflow, config: loadConfig(root).config, model: null });
  assert.deepEqual(prepared.problems, []);
  const worktree = taskWorktree(root, task.dir);
  writeFileSync(join(worktree.path, "keep.txt"), "must remain\n");
  const before = [gitState(root), readFileSync(join(root, task.dir, "task.md"), "utf8"), readFileSync(join(root, task.dir, "record.json"), "utf8")];

  const cancelled = cancelTask(root, task.id, { reason: "不做了" });

  assert.deepEqual(previewCancelTask(root, task.id), cancelled);
  assert.deepEqual(cancelled, { kind: "refused", problems: [`任务 ${task.id} 的执行 ${prepared.run.id} 还没有结束；等它结束，或运行 knit run cancel ${task.id}`] });
  assert.deepEqual([gitState(root), readFileSync(join(root, task.dir, "task.md"), "utf8"), readFileSync(join(root, task.dir, "record.json"), "utf8")], before);
  assert.equal(existsSync(join(root, archiveDirOf(task))), false);
  assert.equal(readFileSync(join(worktree.path, "keep.txt"), "utf8"), "must remain\n");
});

test("真实派发的干净 Worktree 也删除，不报丢弃改动", (t) => {
  const root = runProject(t);
  const { task, worktree } = dispatch(root);

  const { id } = findTask(root, task.id).record.runs.at(-1);
  const round = { pid: process.pid, start: null, sessionDefaults: {}, runIds: [id], stop: null };
  writeRound(root, round);
  const refused = knit(root, "task", "cancel", task.id, "--preview", "--json");
  assert.deepEqual(refused, knit(root, "task", "cancel", task.id, "--reason", "不做了"));
  assert.equal(refused.code, 1);
  assert.equal(refused.stdout, "");
  assert.match(refused.stderr, /正在连续推进/);
  const status = JSON.parse(knit(root, "run", "status", task.id, "--json").stdout);
  assert.deepEqual([status.id, status.dir, status.workflow, status.worktree, status.members[0].run.id], [task.id, task.dir, "feature", worktree, id]);
  assert.deepEqual(status.coordinator, { pid: process.pid, active: true, stop: null });
  assert.deepEqual(status.stageChain[0].runIds, [id]);
  assert.ok(status.nextActions.length);
  writeRound(root, { ...round, stop: "close" });
  const preview = previewCancelTask(root, task.id);
  assert.deepEqual([preview.removeWorktree, preview.deleteBranch, preview.discarded.paths], [true, true, []]);
  const cancelled = cancelTask(root, task.id, { reason: "不做了" });

  assert.equal(cancelled.kind, "cancelled");
  assertArchived(root, task);
  assertRemoved(root, worktree);
  assert.equal(cancelled.cleanup.discardedFiles, 0);
});
