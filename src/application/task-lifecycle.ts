import { sha256Text } from "../contracts/primitives.js";
import type { TaskRecord, TaskStatus } from "../contracts/task.js";
import { lastPassedReview } from "../domain/progress.js";
import { currentStatus, renderTaskDocument, requirementDigest, type TaskDocument } from "../domain/task.js";
import { clarifyStateOf, scenarioStateOf } from "../domain/task-requirements.js";
import { projectRelative } from "../infrastructure/paths.js";
import { coordinatorWriteRefusal, withTaskWriteLock } from "./run-control.js";
import { archiveDirOf, archiveTask, parentWithoutActiveChildren, readTask, saveTask, type LoadedTask, type TaskRefusal, type TaskSummary } from "./task-store.js";
import { cleanCancelledWorktree, inspectCancelledWorktree, projectCheckout, taskWorktree, type WorktreeCleanup } from "./worktree.js";

export interface RequirementProblems {
  readonly kind: "invalidRequirement";
  readonly blocking: number;
  readonly blockingItems: readonly string[];
  readonly scenarioIssues: readonly string[];
  readonly missingScenarios: boolean;
}

export function readyTask(root: string, id: string) {
  return withTaskWriteLock(root, id, () => confirmRequirement(root, id));
}

function confirmRequirement(root: string, id: string): TaskRefusal | RequirementProblems | { kind: "alreadyReady"; title: string } |
  { kind: "ready"; title: string; scenarios: number; assumed: number } {
  const loaded = readTask(root, id);
  if (loaded.kind === "refused") return loaded;
  const { stored, document, record } = loaded.task;
  const running = unfinishedRunRefusal(record, id);
  if (running !== null) return running;
  const status = currentStatus(document, record);
  if (status === "ready") return { kind: "alreadyReady", title: document.frontmatter.title };
  if (status === "active") {
    return { kind: "refused", problems: [`任务正在 ${document.frontmatter.stage} 环节，需求没有变化，不需要重新确认`] };
  }
  if (status !== "draft") return { kind: "refused", problems: [`任务已经结束（${status}）；要继续做就新建一个任务`] };
  const clarify = clarifyStateOf(document.requirement);
  const scenarios = scenarioStateOf(document.requirement);
  const unwritten = document.frontmatter.verification === "independent" && scenarios.scenarios.length === 0;
  if (clarify.blocking > 0 || scenarios.issues.length > 0 || unwritten) {
    return { kind: "invalidRequirement", blocking: clarify.blocking, blockingItems: clarify.blockingItems,
      scenarioIssues: scenarios.issues.map((issue) => issue.message), missingScenarios: unwritten };
  }
  const conflicts = saveTask(root, stored,
    { ...document, frontmatter: { ...document.frontmatter, status: "ready", stage: null } },
    { ...record, confirmedDigest: requirementDigest(document) },
  );
  if (conflicts.length > 0) return { kind: "refused", problems: conflicts };
  return { kind: "ready", title: document.frontmatter.title, scenarios: scenarios.scenarios.length, assumed: clarify.assumed };
}

interface CloseOptions {
  readonly result?: string;
  readonly paths: readonly string[];
  readonly reason?: string;
}

export function closeTask(root: string, id: string, options: CloseOptions) {
  return withTaskWriteLock(root, id, () => completeTask(root, id, options));
}

function completeTask(root: string, id: string, options: CloseOptions): TaskRefusal | { kind: "done"; title: string } |
  { kind: "pathsRegistered"; title: string; paths: readonly string[] } {
  const loaded = readTask(root, id);
  if (loaded.kind === "refused") return loaded;
  const { stored, document, record } = loaded.task;
  const status = currentStatus(document, record);
  const refusal = closeRefusal(status, id, options);
  if (refusal !== null) return { kind: "refused", problems: [refusal] };
  if (status === "done" && record.confirmedDigest !== requirementDigest(document)) {
    return { kind: "refused", problems: ["当前需求与确认记录不符，不能补录改动路径"] };
  }
  const result = options.result?.trim() ?? "";
  if (status !== "done" && result === "") return { kind: "refused", problems: ["--result 不能为空：写做成了什么、完成条件是否都满足、怎么验证的"] };
  const unreviewed = status !== "done" && document.frontmatter.verification === "independent" &&
    lastPassedReview(record) === undefined;
  const reason = options.reason?.trim();
  if (unreviewed && !reason) {
    return { kind: "refused", problems: ["独立审查的任务需要在 Knit 审查通过后才能完成；如已通过其他方式完成审查或用户明确要求直接完成，加 --reason <说明>"] };
  }
  const paths = options.paths.map((path) => ({ path, relative: path === "" ? null : projectRelative(path) }));
  const problems = paths.filter((item) => item.relative === null).map((item) => `--paths 要写项目内的相对路径：${item.path}`);
  if (problems.length > 0) return { kind: "refused", problems };
  const running = unfinishedRunRefusal(record, id);
  if (running !== null) return running;
  const registered = [...new Set(paths.flatMap((item) => item.relative ?? []))].sort();
  const conflicts = saveTask(root, stored, status === "done" ? null : {
    ...document,
    frontmatter: { ...document.frontmatter, status: "done", stage: null },
    result: unreviewed ? `${result}\n\n未通过 Knit 独立审查记录，按说明完成：${reason}` : result,
  }, { ...record, changedPaths: [...new Set([...record.changedPaths, ...registered])].sort() });
  if (conflicts.length) return { kind: "refused", problems: conflicts };
  return status === "done" ? { kind: "pathsRegistered", title: document.frontmatter.title, paths: registered }
    : { kind: "done", title: document.frontmatter.title };
}

function closeRefusal(status: TaskStatus, id: string, options: CloseOptions): string | null {
  if (status === "ready" || status === "active") return null;
  if (status === "draft") return `需求还没有确认，或确认之后改过；先运行 knit task ready ${id}`;
  if (status === "done") return options.result === undefined && options.reason === undefined && options.paths.length > 0
    ? null : "任务已经完成；要改总结直接编辑 task.md 的「结果」，补录改动文件仅传 --paths <path...>";
  return `任务已经结束（${status}），不能再记为完成`;
}

function unfinishedRunRefusal(record: TaskRecord, id: string): TaskRefusal | null {
  const running = record.runs.find((run) => run.endedAt === null);
  return running === undefined ? null : {
    kind: "refused", problems: [`任务 ${id} 的执行 ${running.id} 还没有结束；等它结束，或运行 knit run cancel ${id}`],
  };
}

function cancellationRefusal(task: LoadedTask, reason?: string): TaskRefusal | null {
  if (reason?.trim() === "") return { kind: "refused", problems: ["--reason 不能为空：写为什么不做了"] };
  const { status, id } = task.document.frontmatter;
  if (status === "delivered" || status === "cancelled") return { kind: "refused", problems: [`任务已经结束（${status}），不能取消`] };
  return unfinishedRunRefusal(task.record, id);
}

function cancellationWorktree(task: LoadedTask) {
  return task.record.runs.length && task.record.worktreeEnabled !== false ? taskWorktree(task.root, task.stored.dir) : null;
}

export function previewCancelTask(root: string, id: string, reason?: string) {
  const loaded = readTask(root, id);
  if (loaded.kind === "refused") return loaded;
  const task = loaded.task;
  const refusal = coordinatorWriteRefusal(root, id, task.record) ?? cancellationRefusal(task, reason);
  if (refusal) return refusal;
  const worktree = cancellationWorktree(task);
  const inspection = inspectCancelledWorktree(root, worktree);
  if (inspection.kind === "error") return { kind: "refused", problems: [inspection.error] } satisfies TaskRefusal;
  return { kind: "preview", id, title: task.document.frontmatter.title, archiveDir: archiveDirOf(task.stored),
    projectCheckout: task.record.worktreeEnabled === false ? projectCheckout(root) : null, worktree,
    removeWorktree: inspection.present, deleteBranch: inspection.branchExists, discarded: inspection.discarded,
  } as const;
}

export function cancelTask(root: string, id: string, options: { readonly reason: string }) {
  return withTaskWriteLock(root, id, () => archiveCancelledTask(root, id, options));
}

function archiveCancelledTask(root: string, id: string, options: { readonly reason: string }): TaskRefusal |
  { kind: "cancelled"; title: string; archiveDir: string; cleanup: WorktreeCleanup | null; parent: TaskSummary | null } {
  const loaded = readTask(root, id);
  if (loaded.kind === "refused") return loaded;
  const { stored, document, record } = loaded.task;
  const reason = options.reason.trim();
  const refusal = cancellationRefusal(loaded.task, reason);
  if (refusal) return refusal;
  const cancelled: TaskDocument = {
    ...document,
    frontmatter: { ...document.frontmatter, status: "cancelled", stage: null },
    result: [...(document.result ? [document.result] : []), `已取消：${reason}`].join("\n\n"),
  };
  const conflicts = saveTask(root, stored, cancelled, record);
  if (conflicts.length > 0) return { kind: "refused", problems: conflicts };
  let archiveDir: string;
  try {
    archiveDir = archiveTask(root, stored);
  } catch (error) {
    const versions = { ...stored.versions, task: sha256Text(renderTaskDocument(cancelled)) };
    const rollback = saveTask(root, { ...stored, versions }, document, record);
    return { kind: "refused", problems: [`取消归档失败：${error instanceof Error ? error.message : String(error)}`, ...rollback] };
  }
  const worktree = cancellationWorktree(loaded.task);
  return { kind: "cancelled", title: document.frontmatter.title, archiveDir,
    cleanup: worktree && cleanCancelledWorktree(root, worktree),
    parent: parentWithoutActiveChildren(root, document.frontmatter.parent) };
}
