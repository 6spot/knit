import { lstatSync, readFileSync, readdirSync, realpathSync, rmSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { RUN_FILES, RUNS_DIR, type TaskRun } from "../contracts/task.js";
import { parseTaskDocument, parseTaskRecord, unparsedTaskId } from "../domain/task.js";
import { gitSync, pidAlive, withFileLock } from "../infrastructure/process.js";
import { DEFAULT_RUNTIME_RETAIN_DAYS } from "./project-config.js";
import { RECORD_FILE, TASK_FILE, taskDirectories } from "./task-store.js";

/** 交付已经成功。扫描出错时保留目录，删除过程中出错也要报告已清理的数量。 */
export function cleanArchivedRuns(root: string, currentId: string, currentRuns: readonly TaskRun[], git: boolean,
  retainDays: number | null = DEFAULT_RUNTIME_RETAIN_DAYS) {
  const result = { retainDays, removed: 0, warnings: [] as string[] };
  if (!retainDays) return result;
  try {
    const checkout = realpathSync(root);
    const runs = join(checkout, RUNS_DIR);
    const runtime = dirname(runs);
    const sessions = join(runtime, "host-sessions");
    const cutoff = Date.now() - retainDays * 86_400_000;
    const protectedIds = new Set(currentRuns.map((run) => run.id));
    const candidates = directoryEntries(runs).filter((entry) => entry.isDirectory() && !protectedIds.has(entry.name) &&
      (lstatSync(join(runs, entry.name), { throwIfNoEntry: false })?.mtimeMs ?? Infinity) < cutoff);
    const sessionLocks = new Set(directoryEntries(sessions)
      .filter((entry) => entry.isFile() && /\.(json|lock)$/.test(entry.name) && expiredFile(join(sessions, entry.name), cutoff))
      .map((entry) => join(sessions, entry.name.endsWith(".lock") ? entry.name : `${entry.name}.lock`)));
    const taskLocks = directoryEntries(runtime).filter((entry) => entry.isFile() && /^k-.*\.lock$/.test(entry.name) &&
      entry.name !== `${currentId}.lock` && expiredFile(join(runtime, entry.name), cutoff));
    if (!candidates.length && !sessionLocks.size && !taskLocks.length) return result;
    if (git || hasGitMarker(checkout)) {
      const paths = gitSync(["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"], checkout);
      if (paths.code !== 0) throw new Error(`无法确认 Git 主检出：${paths.stderr.trimEnd()}`);
      const [gitDir, commonDir] = paths.stdout.trimEnd().split("\n");
      if (gitDir !== commonDir) return result;
    }
    for (const lock of sessionLocks) {
      removeExpiredFiles(lock, lock.endsWith(".json.lock") ? lock.slice(0, -5) : null, cutoff, result.warnings);
    }
    const activeDirs = candidates.length || taskLocks.length ? Array.from(taskDirectories(checkout, "active"), (task) => task.dir) : [];
    try {
      if (taskLocks.length) cleanTaskLocks(checkout, activeDirs, runtime, taskLocks.map((entry) => entry.name), cutoff, result.warnings);
    } catch (error) { result.warnings.push(String(error)); }
    if (!candidates.length) return result;
    for (const dir of activeDirs) {
      const file = join(checkout, dir, RECORD_FILE);
      const parsed = parseTaskRecord(readRegularFile(file));
      if (!parsed.record) throw new Error(`${file}：${parsed.problems.join("，")}`);
      parsed.record.runs.forEach((run) => protectedIds.add(run.id));
    }
    for (const { name: id } of candidates) {
      if (protectedIds.has(id)) continue;
      const dir = join(runs, id);
      try {
        if (!expiredTree(dir, cutoff)) continue;
        if ([RUN_FILES.workerFile, RUN_FILES.paneFile].some((name) => registeredPidAlive(join(dir, name)))) continue;
        rmSync(dir, { recursive: true });
        result.removed++;
      } catch (error) {
        result.warnings.push(`${id}：${String(error)}`);
      }
    }
  } catch (error) {
    result.warnings.push(String(error));
  }
  return result;
}

// 交付允许在非 Git 项目中运行。Git 探测失败但仍有 .git 时，清理前必须核实检出身份。
function hasGitMarker(dir: string): boolean {
  if (lstatSync(join(dir, ".git"), { throwIfNoEntry: false })) return true;
  const parent = dirname(dir);
  return parent !== dir && hasGitMarker(parent);
}

function directoryEntries(path: string) {
  if (!lstatSync(path, { throwIfNoEntry: false })) return [];
  if (realpathSync(path) !== path) throw new Error(`${path} 路径含符号链接`);
  return readdirSync(path, { withFileTypes: true });
}

function cleanTaskLocks(root: string, activeDirs: string[], runtime: string, names: string[], cutoff: number, warnings: string[]) {
  const active = new Set(activeDirs.map((dir) => {
    const file = join(root, dir, TASK_FILE);
    const markdown = readRegularFile(file) ?? "";
    const id = parseTaskDocument(markdown).document?.frontmatter.id ?? unparsedTaskId(markdown);
    if (!id) throw new Error(`${file} 无法确认活跃任务 ID`);
    return id;
  }));
  names.filter((name) => !active.has(name.slice(0, -5))).forEach((name) => removeExpiredFiles(join(runtime, name), null, cutoff, warnings));
}

function expiredFile(path: string, cutoff: number) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  return stat?.isFile() && stat.mtimeMs < cutoff;
}

function removeExpiredFiles(lock: string, session: string | null, cutoff: number, warnings: string[]) {
  try {
    const before = lstatSync(lock, { throwIfNoEntry: false });
    if (before ? !before.isFile() : !session || !expiredFile(session, cutoff)) return;
    withFileLock(lock, 0, () => {
      const current = lstatSync(lock, { throwIfNoEntry: false });
      if (!current?.isFile() || (before && (current.dev !== before.dev || current.ino !== before.ino))) return;
      if (session) {
        const state = lstatSync(session, { throwIfNoEntry: false });
        if (state && (!state.isFile() || state.mtimeMs >= cutoff)) return;
        if (state) unlinkSync(session);
      }
      // 缺少配套锁文件的过期会话也要加锁，成功清理后连同本次创建的锁一起移除。
      if (!before || expiredFile(lock, cutoff)) unlinkSync(lock);
    }, () => {});
  } catch (error) {
    warnings.push(`${lock}：${String(error)}`);
  }
}

function expiredTree(path: string, cutoff: number): boolean {
  const stat = lstatSync(path);
  return stat.mtimeMs < cutoff && (!stat.isDirectory() || readdirSync(path).every((name) => expiredTree(join(path, name), cutoff)));
}

function readRegularFile(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile()) throw new Error(`${path} 不是普通文件`);
  return readFileSync(path, "utf8");
}

function registeredPidAlive(file: string) {
  const json = readRegularFile(file);
  if (json === null) return false;
  const registration: unknown = JSON.parse(json);
  if (!registration || typeof registration !== "object" || !("pid" in registration) ||
      typeof registration.pid !== "number" || !Number.isInteger(registration.pid) || registration.pid <= 0) {
    throw new Error(`${file} 缺少有效的进程号`);
  }
  // 清理只需证明进程已退出。PID 已被复用时也保留目录，避免枚举整张进程表。
  return pidAlive(registration.pid);
}
