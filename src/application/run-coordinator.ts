import { readFileSync } from "node:fs";
import { join } from "node:path";
import { RUNS_DIR, type TaskRecord } from "../contracts/task.js";
import { batchOf, nextStep } from "../domain/progress.js";
import { selectWorkflow } from "../domain/workflow.js";
import { atomicWrite } from "../infrastructure/fs.js";
import { registeredPid, type WorkerProcess } from "../infrastructure/process.js";
import { loadConfig } from "./project-config.js";
import { startRun, waitRun, withTaskRunLock, type DispatchCommands } from "./run-control.js";
import type { PrepareRunInput } from "./run-prepare.js";

export interface RunRound extends WorkerProcess {
  readonly sessionDefaults: PrepareRunInput["sessionDefaults"];
  readonly runIds: readonly string[];
  readonly stop: string | null;
}

function roundFile(root: string, id: string) {
  return join(root, RUNS_DIR, id, "coordinator.json");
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

export async function coordinate(root: string, taskId: string, firstId: string, commands: DispatchCommands) {
  const stopReason = async () => {
    for (;;) {
      const waited = await waitRun(root, taskId, undefined, undefined, { batchOnly: true });
      if (!waited.task || !waited.workflow) return waited.problems.join("；");
      const round = readRound(root, firstId);
      if (!round || round.stop !== null || round.pid !== process.pid) return null;
      const { document, record } = waited.task;
      const batch = batchOf(record, record.runs.find((run) => run.id === round.runIds.at(-1)));
      if (!batch.length || batch.some((run) => !run.endedAt)) return "执行尚未结算";
      if (batch.length === 1 && batch[0]!.failure !== null) return batch[0]!.failure;
      if (batch.length === 1 && batch[0]!.verdict === "blocked") return "blocked";
      const workflow = selectWorkflow(waited.workflow, document.frontmatter.workflow);
      if (workflow instanceof Error) return workflow.message;
      const step = nextStep(workflow, document.frontmatter.verification, record);
      if (step.kind !== "stage") return step.kind;
      const config = loadConfig(root);
      if (!config.config) return `续派失败：${config.problems.join("；")}`;
      const prepared = startRun({ root, taskId, workflow: waited.workflow, config: config.config,
        model: null, sessionDefaults: round.sessionDefaults, ...commands, continuing: round });
      if (!prepared.run) return `续派失败：${prepared.problems.join("；")}`;
    }
  };
  const reason = await stopReason().catch((error: unknown) => `推进失败：${String(error)}`);
  if (reason === null) return;
  withTaskRunLock(root, taskId, 5000, () => {
    const round = readRound(root, firstId);
    if (round?.stop === null && round.pid === process.pid) writeRound(root, { ...round, stop: reason });
  }, () => { throw new Error("未能登记推进停机原因"); });
}
