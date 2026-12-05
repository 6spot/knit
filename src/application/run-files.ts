import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { inspect } from "node:util";
import { RUN_FILES, RUNS_DIR, type TaskRecord } from "../contracts/task.js";
import { atomicWrite } from "../infrastructure/fs.js";
import { registeredPid, type WorkerProcess } from "../infrastructure/process.js";
import type { PrepareRunInput } from "./run-prepare.js";

export const SESSION_FILE_LOCATOR = "session-file.txt";

export interface RunRound extends WorkerProcess {
  readonly sessionDefaults: PrepareRunInput["sessionDefaults"];
  readonly runIds: readonly string[];
  readonly stop: string | null;
}

function roundFile(root: string, id: string) {
  return join(root, RUNS_DIR, id, RUN_FILES.coordinatorFile);
}

export function readRound(root: string, id: string): RunRound | null {
  try { return JSON.parse(readFileSync(roundFile(root, id), "utf8")); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export function writeRound(root: string, round: RunRound) {
  atomicWrite({ path: roundFile(root, round.runIds[0]!), data: Buffer.from(JSON.stringify(round)) });
}

export function currentRound(root: string, record: TaskRecord) {
  const last = record.runs.at(-1);
  for (const run of record.runs.toReversed()) {
    const round = readRound(root, run.id);
    if (round) return last && round.runIds.includes(last.id) ? round : null;
  }
  return null;
}

export function liveCoordinator(round: RunRound | null) {
  return round?.stop === null ? registeredPid(round) : null;
}

export function readSessionFile(dir: string): string | null {
  const locator = join(dir, SESSION_FILE_LOCATOR);
  return existsSync(locator) ? readFileSync(locator, "utf8") : null;
}

export function logSessionMode(dir: string, message: string): void {
  appendFileSync(join(dir, RUN_FILES.workerLog), `会话模式：${message.replace(/\s*\n\s*/g, " ")}\n`);
}

export function readSessionNotice(dir: string): string | undefined {
  const log = join(dir, RUN_FILES.workerLog);
  return existsSync(log) ? readFileSync(log, "utf8").split("\n").findLast((line) => line.startsWith("会话模式：")) : undefined;
}

export function logWorkerError(dir: string, error: unknown): void {
  const text = `${error instanceof Error ? inspect(error) : String(error)}\n`;
  try {
    appendFileSync(join(dir, RUN_FILES.workerLog), text);
  } catch {
    process.stderr.write(text);
  }
}
