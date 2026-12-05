import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { RUNS_DIR, TASK_ID_PATTERN, type TaskRecord } from "../contracts/task.js";
import { withFileLock } from "../infrastructure/process.js";
import { currentRound, liveCoordinator } from "./run-files.js";
import { readTask, type LoadedTask, type TaskRefusal } from "./task-store.js";

export function unfinishedRunRefusal(record: TaskRecord, id: string): TaskRefusal | null {
  const running = record.runs.find((run) => run.endedAt === null);
  return running === undefined ? null : {
    kind: "refused", problems: [`任务 ${id} 的执行 ${running.id} 还没有结束；等它结束，或运行 knit run cancel ${id}`],
  };
}

function taskLockPath(root: string, taskId: string): string {
  return join(root, dirname(RUNS_DIR), `${taskId}.lock`);
}

export function withTaskRunLock<T>(root: string, taskId: string, timeout: number, action: () => T, busy: () => T): T {
  return withFileLock(taskLockPath(root, taskId), timeout, action, busy);
}

export function coordinatorWriteRefusal(root: string, id: string, record: TaskRecord): TaskRefusal | null {
  return liveCoordinator(currentRound(root, record)) === null ? null : {
    kind: "refused", problems: [`任务 ${id} 正在连续推进；等它结束，或运行 knit run cancel ${id}`],
  };
}

export function withTaskWriteLock<T>(root: string, id: string, action: (task: LoadedTask) => T): T | TaskRefusal {
  const valid = new RegExp(TASK_ID_PATTERN).test(id);
  if (!valid || !existsSync(taskLockPath(root, id))) {
    const loaded = readTask(root, id);
    if (loaded.kind === "refused") return loaded;
  }
  return withTaskRunLock<T | TaskRefusal>(root, id, 0, () => {
    const loaded = readTask(root, id);
    if (loaded.kind === "refused") return loaded;
    return coordinatorWriteRefusal(root, id, loaded.task.record) ?? action(loaded.task);
  },
    () => ({ kind: "refused", problems: [`任务 ${id} 正在写入，请稍后重试`] }));
}

export function taskRunLockHeld(root: string, taskId: string): boolean {
  const path = taskLockPath(root, taskId);
  try { return withFileLock(path, 0, () => false, () => true, true); }
  catch (error) {
    if (error instanceof Error && "errcode" in error) {
      if (error.errcode === 14) return false; // SQLITE_CANTOPEN
      if (error.errcode === 26) throw new Error(`任务锁 ${path} 已损坏；确认没有派发和结算进程后移走该文件，再重试`, { cause: error });
    }
    throw error;
  }
}
