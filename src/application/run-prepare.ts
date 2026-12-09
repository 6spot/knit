/**
 * 派发一个环节的第一步：检查能不能派发，把交给执行者的内容和工作区的记录存下来，
 * 在任务的执行记录里登记这一次。不能派发时说明原因，不登记执行。
 */
import { coordinatorWriteRefusal, unfinishedRunRefusal, withTaskRunLock } from "./run-lock.js";
import { logSessionMode, currentRound } from "./run-files.js";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { RUN_FILES, RUNS_DIR, TASK_ID_REGEX, type TaskRecord, type TaskRun } from "../contracts/task.js";
import { type AgentName, type ThinkingLevel, type ToolCapability } from "../contracts/workflow.js";
import { batchOf, completedBatches, dispatchLimit, lastPassedReview, nextStep, resumeDecision, type NextStep } from "../domain/progress.js";
import { stageRules } from "../domain/report.js";
import { currentStatus, parseTaskDocument, recordedPaths, requirementDigest } from "../domain/task.js";
import { resolveExecutor, selectWorkflow, type WorkflowRoute, workflowPrompts, type WorkflowDefinition, type WorkflowStage } from "../domain/workflow.js";
import { atomicWrite } from "../infrastructure/fs.js";
import { fileURLToPath } from "node:url";
import { sha256Text } from "../contracts/primitives.js";
import { gitSync, insideGit, shellQuote } from "../infrastructure/process.js";
import type { ProjectConfig } from "./project-config.js";
import { appendReviewChanges, loadHandoffSources, prepareHandoff, resumeMessage, taskWarnings, type HandoffReport } from "./handoff.js";
import { reviewChanges } from "./review-changes.js";
import { findTask, saveTask, type LoadedTask } from "./task-store.js";
import { changesBetween, fingerprint, takeSnapshot, type WorkspaceSnapshot } from "./workspace.js";
import { ensureWorktree, rollbackWorktree, taskCheckout, existingTaskWorktree, type TaskWorktree } from "./worktree.js";

export interface PrepareRunInput {
  readonly root: string;
  readonly taskId: string;
  readonly workflow: WorkflowDefinition;
  readonly fresh?: boolean;
  readonly instruction?: string;
  readonly stage?: string;
  readonly executors?: readonly string[];
  readonly config: ProjectConfig;
  /** 本次派发的模型覆盖值。null 时按实际 Agent 的规格取值。 */
  readonly model: string | null;
  /** 本次派发的思考等级覆盖值。省略时按实际 Agent 的规格取值。 */
  readonly thinking?: string | null;
  /** 客户端边界观察到的主会话缺省值，不作为命令行覆盖。 */
  readonly sessionDefaults?: { readonly agent?: AgentName; readonly model: string | null; readonly thinking: string | null };
  readonly checkAgent?: (agent: AgentName, capabilities: readonly ToolCapability[] | null, worktree: TaskWorktree) => string | null;
  readonly workspaceCopies?: (agent: AgentName) => Readonly<Record<string, string>> | undefined;
}

export interface PreparedRun {
  readonly id: string;
  /** 执行目录，相对项目根。 */
  readonly dir: string;
  readonly stage: WorkflowStage;
  readonly worktree: TaskWorktree;
  readonly agent: AgentName;
  /** 生效的模型。null 时由客户端取缺省。 */
  readonly model: string | null;
  /** 最后用的思考等级；null 时让客户端自己取缺省。 */
  readonly thinking: ThinkingLevel | null;
  /** 同批成员使用各自的执行器标识。 */
  readonly executor?: string;
  /** 这次新建目录后运行的准备命令数；没运行时不带这个字段。 */
  readonly setupCommands?: number;
}

export type PrepareRunResult =
  | { readonly run: PreparedRun; readonly runs: readonly PreparedRun[]; readonly title: string; readonly problems: readonly []; readonly warnings: readonly string[] }
  | { readonly run: null; readonly problems: readonly string[] };

function refuse(...problems: string[]): PrepareRunResult {
  return { run: null, problems };
}

export function prepareRun(input: PrepareRunInput, startWorker?: (run: PreparedRun) => void, round?: {
  readonly continuing?: string;
  readonly register: (runs: readonly PreparedRun[]) => void;
}): PrepareRunResult {
  const { root, taskId } = input;
  const missing = () => refuse(`没有任务 ${taskId}；用 knit task list 查看现有任务`);
  const initial = findTask(root, taskId, { includeWorktrees: false });
  if (initial === null) return missing();
  // 损坏的任务可以按原始 id 查到，只有合法任务 id 才能用于锁文件名。
  if (!TASK_ID_REGEX.test(taskId)) return refuse(...initial.problems);
  if (!insideGit(root)) {
    return refuse("这个目录不在 Git 仓库里，不能派发执行者");
  }
  return withTaskRunLock(root, taskId, round?.continuing ? 5000 : 0, () => {
    const stored = findTask(root, taskId, { includeWorktrees: false });
    if (stored === null) return missing();
    const { document, record } = stored;
    if (document === null || record === null) return refuse(...stored.problems);
    if (round?.continuing !== undefined) {
      const current = currentRound(root, record);
      if (current?.runIds[0] !== round.continuing || current.stop !== null || current.pid !== process.pid) return refuse("本轮连续推进已停止");
    } else {
      const refusal = coordinatorWriteRefusal(root, taskId, record);
      if (refusal) return refuse(...refusal.problems);
    }
    const prepared = prepareStage(input, { root, stored, document, record });
    if (!prepared.run || !startWorker) return prepared;
    for (const [index, run] of prepared.runs.entries()) {
      try {
        if (index === 0) round?.register(prepared.runs);
        startWorker(run);
      }
      catch (error) {
        const failure = `执行者启动失败：${String(error)}`;
        const pending = new Set(prepared.runs.slice(index).map((member) => member.id));
        const latest = findTask(root, taskId, { includeWorktrees: false });
        if (!latest?.record) return refuse(failure, ...(latest?.problems ?? ["无法读取执行记录"]));
        const endedAt = new Date().toISOString();
        return refuse(failure, ...saveTask(root, latest, null, { ...latest.record,
          runs: latest.record.runs.map((item) => pending.has(item.id) ? { ...item, endedAt, failure } : item) }));
      }
    }
    return prepared;
  }, () => refuse(`任务 ${taskId} 正在准备或结算执行，请稍后重试`));
}

function prepareStage(input: PrepareRunInput, task: LoadedTask): PrepareRunResult {
  const { root, document, record } = task;
  const taskId = input.taskId;
  const status = currentStatus(document, record);
  if (status === "draft") return refuse(`需求还没有确认，或确认之后改过；先运行 knit task ready ${taskId}`);
  if (status !== "ready" && status !== "active") return refuse(`任务已经结束（${status}），不能再派发`);
  // 依赖的任务已经归档的也算在内。
  let refs: string[] | undefined;
  const dependencyRefs = () => refs ??= gitSync(["for-each-ref", "--format=%(refname)", "refs/heads/knit/"], root).stdout.split("\n").filter(Boolean);
  const waiting = document.frontmatter.dependsOn.flatMap((id) => dependencyProblems(root, id, dependencyRefs));
  if (waiting.length > 0) return refuse(...waiting);
  const running = unfinishedRunRefusal(record, taskId);
  if (running) return refuse(...running.problems);
  const route = selectWorkflow(input.workflow, document.frontmatter.workflow);
  if (route instanceof Error) return refuse(route.message);
  const step = nextStep(route, document.frontmatter.verification, record);
  if (step.kind === "close") {
    if (document.frontmatter.verification === "independent" && lastPassedReview(record) === undefined) {
      return refuse(`所有环节已结束且无 Knit 独立审查通过记录；核对后带说明运行 knit task close ${taskId} --result <总结> --reason <说明>，或用 knit task cancel ${taskId} --reason <原因> 取消`);
    }
    return refuse(`所有环节都做完了；核对之后运行 knit task close ${taskId}`);
  }
  if (step.kind === "limit") return refuse(...limitNotice(taskId, route, record, step));
  if (input.instruction !== undefined && !input.instruction.trim()) return refuse("主会话修改指令不能为空");
  if (input.stage !== undefined && step.kind !== "arbitrate") return refuse("只有批次等待主会话裁决时可以指定 --stage");
  if (input.executors !== undefined) {
    if (input.executors.length === 0 || input.executors.some((id) => !id.trim())) return refuse("--executor 不能为空");
    if (new Set(input.executors).size !== input.executors.length) return refuse("--executor 不能包含重复的执行器 ID");
    if (step.kind !== "arbitrate") return refuse("只有并行批次等待主会话裁决时可以指定 --executor");
  }
  if (step.kind === "arbitrate" && !input.instruction && !input.stage && !input.executors) return refuse(...arbitrationNotice(taskId, step));
  const originStageId = step.kind === "arbitrate" ? step.reports[0]?.run.stage : undefined;
  const originBatchId = step.kind === "arbitrate" ? step.reports[0]?.run.batchId : undefined;
  if (input.executors !== undefined) {
    if (!originStageId || !originBatchId) return refuse("当前批次不支持单成员补跑");
    if (input.stage !== undefined && input.stage !== originStageId) return refuse(`单成员补跑只能针对原并行环节 ${originStageId}，不能指定 --stage ${input.stage}`);
    if (step.kind === "arbitrate" && step.reports.some(({ run }) => run.verdict === "changes_requested")) {
      return refuse("原并行批次存在 changes_requested，不能单成员补跑；请整批重审或回退实现处理");
    }
    if (step.kind === "arbitrate" && step.reports.some(({ run }) => !(run.failure === null && run.verdict === "pass") && run.failure === null && run.verdict !== "blocked")) {
      return refuse("原并行批次存在非失败或非 blocked 的未通过结论，不能单成员补跑；请整批重审");
    }
  }
  const stageId = input.executors !== undefined ? originStageId! : (input.stage ?? step.stage.id);
  const stage = route.stages.find((item) => item.id === stageId);
  if (!stage) return refuse(`流程里没有环节 ${stageId}`);
  const retryBatch = (() => {
    if (input.executors === undefined || step.kind !== "arbitrate") return undefined;
    const errors = input.executors.flatMap((id) => {
      if (!stage.executors.some((item) => item.id === id)) return [`环节 ${stage.id} 中没有执行器 ${id}`];
      const member = step.reports.find(({ run }) => run.executor === id)?.run;
      if (!member) return [`原批次中没有执行器 ${id}`];
      if (member.failure === null && member.verdict === "pass") return [`执行器 ${id} 在原批次中已通过（pass），无需单独补跑`];
      return [];
    });
    if (errors.length) return errors;
    return { batchId: originBatchId!, passedRuns: step.reports.map(({ run }) => run).filter((run) => run.failure === null && run.verdict === "pass") };
  })();
  if (Array.isArray(retryBatch)) return refuse(...retryBatch);
  if (step.kind === "arbitrate" && !retryBatch) {
    const limit = dispatchLimit(record, stage, originStageId);
    if (limit) return refuse(...limitNotice(taskId, route, record, limit));
  }
  const selectedExecutors = input.executors !== undefined
    ? input.executors.map((id) => stage.executors.find((item) => item.id === id)!)
    : stage.executors;
  const targets = selectedExecutors.map((executor) => resolveExecutor(input, executor));
  const problems = targets.flatMap((target) => {
    if (target.missingModel) return [target.missingModel];
    if (target.modelProblem) return [`--model ${target.modelProblem}：${target.model}`];
    if (target.thinkingProblem) return [`思考等级${target.thinkingProblem}：${target.requestedThinking}`];
    return [];
  });
  if (problems.length) return refuse(...problems);

  if (gitSync(["rev-parse", "--verify", "--quiet", "HEAD"], root).code !== 0) {
    return refuse("这个 Git 仓库还没有提交；先提交一次，再派发执行者");
  }
  return prepareExecutors(input, task, route, stage, targets, retryBatch);
}

interface RetryBatch {
  readonly batchId: string;
  readonly passedRuns: readonly TaskRun[];
}

function prepareExecutors(input: PrepareRunInput, task: LoadedTask, route: WorkflowRoute, stage: WorkflowStage, targets: readonly ReturnType<typeof resolveExecutor>[], retryBatch?: RetryBatch): PrepareRunResult {
  const { root, stored, document, record } = task;
  const worktreeEnabled = record.worktreeEnabled ?? route.worktree ?? input.config.worktree?.enabled ?? true;
  const worktree = taskCheckout(root, stored.dir, worktreeEnabled);
  const agents = [...new Set(targets.map((target) => target.agent))];
  const checkIsolation = () => agents.flatMap((agent) => input.checkAgent?.(agent, stage.tools, worktree) ?? []);
  const unavailable = checkIsolation();
  if (unavailable.length) return refuse(...unavailable);
  const preparedWorktree = worktreeEnabled ? ensureWorktree(root, worktree) : null;
  if (preparedWorktree?.problems.length) return refuse(...preparedWorktree.problems);
  const refusePrepared = (problems: readonly string[], force = false) =>
    refuse(...problems, ...(preparedWorktree ? rollbackWorktree(root, worktree, preparedWorktree, force) : []));
  if (retryBatch && retryBatch.passedRuns.length > 0) {
    const snapshotProblem = verifyPassedSnapshots(root, worktree.path, route, record, retryBatch.passedRuns, input.workspaceCopies);
    if (snapshotProblem !== null) return refusePrepared([snapshotProblem]);
  }

  const batches = completedBatches(record);
  const lastBatch = batches.at(-1) ?? [];
  const sameStageParallel = stage.executors.length > 1 && lastBatch[0]?.stage === stage.id;
  const previous = sameStageParallel ? (batches.findLast((batch) => batch[0]?.stage !== stage.id) ?? []) : lastBatch;
  const metadata = worktreeEnabled ? gitSync(["rev-parse", "--absolute-git-dir"], worktree.path) : null;
  if (metadata && metadata.code !== 0) return refusePrepared([metadata.stderr]);
  const marker = metadata && join(metadata.stdout.trimEnd(), "knit-setup.sha256");
  const commands = worktreeEnabled ? input.config.worktree?.setup ?? [] : [];
  const digest = sha256Text(JSON.stringify(commands));
  const setup = marker && existsSync(marker) && readFileSync(marker, "utf8") === digest ? [] : commands;
  const batchId = retryBatch ? retryBatch.batchId : targets.length > 1 ? `b-${randomBytes(6).toString("hex")}` : undefined;
  const runs = targets.map(({ executor, agent, model, thinking }) => {
    const id = `r-${randomBytes(6).toString("hex")}`;
    return { id, dir: `${RUNS_DIR}/${id}`, stage, worktree, agent, model, thinking,
      ...(batchId ? { executor: executor.id } : {}), ...(setup.length ? { setupCommands: setup.length } : {}) };
  });
  const discard = (issues: readonly string[]) => {
    runs.forEach((run) => rmSync(join(root, run.dir), { recursive: true, force: true }));
    return refusePrepared(issues, setup.length > 0);
  };
  const warnings: string[] = [];
  try {
    const reports = previous.map((run) => reportOf(root, run));
    const resumeReports = sameStageParallel ? [] : reports;
    const shared = { root, worktree: worktree.path, task: { dir: stored.dir, document }, stage, limits: input.config.handoff };
    const sources = loadHandoffSources(shared);
    warnings.push(...taskWarnings(root, document, input.workflow, stage.id, sources.standards));
    const handoffs = targets.map(({ executor }) => {
      const own = batches.flat().findLast((run) => run.stage === stage.id && (!run.executor || run.executor === executor.id));
      return prepareHandoff({ ...shared, stage: { ...stage, prompt: executor.prompt }, previous: reports,
        own: own && !previous.includes(own) ? reportOf(root, own) : null,
        instruction: input.instruction }, sources);
    });
    const issues = handoffs.flatMap((handoff) => handoff.problems);
    if (issues.length) return refusePrepared(issues);
    if (marker && (!commands.length || setup.length)) rmSync(marker, { force: true });
    if (marker && setup.length) {
      const result = spawnSync(process.execPath, [fileURLToPath(new URL("./worktree-setup.js", import.meta.url))], {
        cwd: worktree.path, encoding: "utf8", stdio: ["pipe", "pipe", "inherit"],
        input: JSON.stringify({ commands, timeoutSeconds: input.config.worktree?.setupTimeoutSeconds ?? null, parent: process.pid }),
      });
      if (result.status !== 0) return refusePrepared([result.stdout || `准备命令失败：${result.error?.message ?? result.signal}`], true);
      atomicWrite({ path: marker, data: Buffer.from(digest) });
      const unavailableAfterSetup = checkIsolation();
      if (unavailableAfterSetup.length) return refusePrepared(unavailableAfterSetup, true);
    }
    const changes = Object.hasOwn(stage.report, "verdict") ? reviewChanges(worktree.path, worktreeEnabled ? undefined : recordedPaths(record)) : null;
    const snapshot = Buffer.from(`${JSON.stringify(takeSnapshot(worktree.path, workflowPrompts(route)))}\n`);
    runs.forEach((run, index) => {
      const dir = join(root, run.dir);
      mkdirSync(dir, { recursive: true });
      const rules = stageRules(route, stage, worktreeEnabled);
      const handoff = handoffs[index]!;
      const system = `${handoff.systemPrompt}\n\n${rules}`;
      writeFileSync(join(dir, RUN_FILES.systemFile), system);
      prepareResumeHandoff(dir, input, record, run, resumeReports, rules, handoff.standardsDigest, changes);
      writeFileSync(join(dir, RUN_FILES.messageFile), handoff.message(changes, rules));
      atomicWrite({ path: join(dir, RUN_FILES.beforeFile), data: snapshot });
    });
  } catch (error) {
    return discard([error instanceof Error ? error.message : String(error)]);
  }
  const startedAt = new Date().toISOString();
  const conflicts = saveTask(root, stored,
    { ...document, frontmatter: { ...document.frontmatter, status: "active", stage: stage.id } },
    { ...record, worktreeEnabled, runs: [...record.runs, ...runs.map((run) => ({
      id: run.id, stage: stage.id, agent: run.agent, executor: run.executor, batchId, startedAt,
      endedAt: null, verdict: null, failure: null, requirementDigest: requirementDigest(document), changedPaths: [], sessionFile: null, resumeId: null,
    }))] });
  if (conflicts.length) return discard(conflicts);
  return { run: runs[0]!, runs, title: document.frontmatter.title, problems: [], warnings };
}

function prepareResumeHandoff(dir: string, input: PrepareRunInput, record: TaskRecord, run: PreparedRun, reports: readonly HandoffReport[], rules: string, standardsDigest: string, changes: ReturnType<typeof reviewChanges>): void {
  if (run.stage.resume) writeFileSync(join(dir, RUN_FILES.standardsDigestFile), standardsDigest);
  if (input.fresh) return logSessionMode(dir, "新会话（指定了 --fresh）");
  if (!run.stage.resume) return;
  const decision = resumeDecision(record, { stage: run.stage.id, executor: run.executor, agent: run.agent });
  const prior = decision.run;
  if (prior?.resumeId) {
    const priorDigest = join(input.root, RUNS_DIR, prior.id, RUN_FILES.standardsDigestFile);
    if (!existsSync(priorDigest) || readFileSync(priorDigest, "utf8") !== standardsDigest) {
      return logSessionMode(dir, "已自动回退新会话（适用规范已有更新或缺少规范摘要）");
    }
    const inlineLimits = run.stage.tools !== null && !run.stage.tools.includes("read") ? input.config.handoff : undefined;
    writeFileSync(join(dir, RUN_FILES.resumeIdFile), prior.resumeId);
    const message = resumeMessage(input.instruction, reports, rules, inlineLimits, prior.failure);
    writeFileSync(join(dir, RUN_FILES.resumeMessageFile), appendReviewChanges(message, changes, input.config.handoff, 0, run.stage.tools == null || run.stage.tools.includes("exec")));
    return;
  }
  if (decision.reason) logSessionMode(dir, `已自动回退新会话（${decision.reason}）`);
}

export function retryableBatchExecutors(step: Extract<NextStep, { kind: "arbitrate" }>): string[] {
  const runs = step.reports.map(({ run }) => run);
  if (!runs.some((run) => run.failure === null && run.verdict === "pass")) return [];
  if (runs.some((run) => run.verdict === "changes_requested")) return [];
  const pending = runs.filter((run) => !(run.failure === null && run.verdict === "pass"));
  if (!pending.length || pending.some((run) => run.failure === null && run.verdict !== "blocked")) return [];
  return pending.flatMap((run) => run.executor ? [run.executor] : []);
}

export function arbitrationNotice(id: string, step: Extract<NextStep, { kind: "arbitrate" }>): string[] {
  const retryable = retryableBatchExecutors(step);
  return ["批次已结束，等待主会话裁决汇总。", ...step.reports.map(({ run, path }) =>
    `  ${run.executor ?? run.id}（${run.agent}）：${run.failure ?? run.verdict ?? "正常结束"}，${path}`),
    ...(retryable.length ? [`若工作区未变更，可仅补跑未通过成员：knit run start ${id} --executor ${retryable.join(" ")}。`] : []),
    `主会话汇总后派发${step.stage.name}：knit run start ${id} --instruction <修改指令>；指定环节用 --stage <环节>。`];
}

function verifyPassedSnapshots(
  root: string,
  cwd: string,
  route: WorkflowRoute,
  record: TaskRecord,
  passedRuns: readonly TaskRun[],
  workspaceCopies?: PrepareRunInput["workspaceCopies"],
): string | null {
  const current = takeSnapshot(cwd, workflowPrompts(route));
  if (workspaceCopies && passedRuns[0]) {
    for (const member of batchOf(record, passedRuns[0])) {
      const memberDir = join(root, RUNS_DIR, member.id);
      for (const [path, copy] of Object.entries(workspaceCopies(member.agent) ?? {})) {
        if (current.files[path] !== undefined && existsSync(join(memberDir, copy)) && current.files[path] === fingerprint(memberDir, copy)) {
          delete current.files[path];
        }
      }
    }
  }
  for (const passed of passedRuns) {
    const label = passed.executor ?? passed.id;
    const snapshot = readSnapshot(join(root, RUNS_DIR, passed.id, RUN_FILES.afterFile));
    if (snapshot instanceof Error) {
      return `原批次已通过成员 ${label} 缺少有效的审查快照（after.json），无法校验工作区一致性，请整批重审`;
    }
    const diff = changesBetween(snapshot, current);
    if (diff.head !== null || diff.changedPaths.length > 0) {
      return `工作区相对已通过成员 ${label} 的审查快照已发生变化，不能单成员补跑，请整批重审`;
    }
  }
  return null;
}

function readSnapshot(path: string): WorkspaceSnapshot | Error {
  try {
    const data = JSON.parse(readFileSync(path, "utf8"));
    if (data && (data.head === null || typeof data.head === "string") && data.files && typeof data.files === "object" &&
        !Array.isArray(data.files) && Object.values(data.files).every((value) => typeof value === "string")) return data;
    return new Error("after.json 快照格式损坏");
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

function dependencyProblems(root: string, id: string, dependencyRefs: () => string[]): string[] {
  const dependency = findTask(root, id, { includeWorktrees: false, requireDocument: true });
  if (!dependency?.document) {
    const refs = dependencyRefs();
    const files = refs.length ? gitSync(["grep", "-l", "-z", "-F", "-e", id, ...refs, "--", ":(glob).knit/tasks/**/task.md"], root).stdout : "";
    const branches = files.split("\0").filter(Boolean).flatMap((file) => {
      const colon = file.indexOf(":");
      const reference = file.slice(0, colon);
      const branch = `knit/${basename(dirname(file.slice(colon + 1)))}`;
      return reference === `refs/heads/${branch}` && parseTaskDocument(gitSync(["show", file], root).stdout).document?.frontmatter.id === id ? [branch] : [];
    });
    return [
      `主检出里找不到依赖的任务：${id}；可能已经在任务分支上交付、还没有合并，也可能确实不存在；交付并合并之后再派发` +
      branches.map((branch) => `\n任务分支：${branch}；在主检出里运行 git merge --no-edit ${shellQuote(branch)}`).join(""),
    ];
  }
  const status = dependency.document.frontmatter.status;
  if (status === "cancelled") return [`依赖的任务还没有完成：${id}（${status}）`];
  if (status !== "delivered") return [`依赖的任务还没有交付：${id}（${status}）；交付并合并之后再派发`];
  const worktree = existingTaskWorktree(root, dependency.dir, dependency.record);
  if (!worktree) return [];
  const branch = worktree.branch;
  const reference = `refs/heads/${branch}`;
  if (gitSync(["show-ref", "--verify", "--quiet", reference], root).code !== 0) return [];
  if (gitSync(["merge-base", "--is-ancestor", reference, "HEAD"], root).code === 0) return [];
  return [`依赖的任务已经交付，但任务分支还没有合并进主检出的当前分支：${id}（${branch}）；在主检出里运行 git merge --no-edit ${shellQuote(branch)}，合并之后再派发`];
}

/**
 * 返工到了上限时交回主会话的话：各轮报告在哪里，可以走哪几条路。
 * 不读报告的内容，不生成汇总。
 */
export function limitNotice(
  taskId: string,
  workflow: WorkflowRoute,
  record: TaskRecord,
  step: Extract<NextStep, { kind: "limit" }>,
): string[] {
  const nameOf = (stageId: string) => workflow.stages.find((stage) => stage.id === stageId)?.name ?? stageId;
  return [
    `${step.stage.name}环节已经进入 ${step.entries} 次，到了上限，不再派发。各轮的报告：`,
    ...completedBatches(record).flat().map(
      (run) => `  ${nameOf(run.stage)}（${run.id}）${run.verdict ?? ""}：${RUNS_DIR}/${run.id}/${RUN_FILES.reportFile}`,
    ),
    "可以走的路：",
    `  1. 主会话直接修，改完运行 knit task close ${taskId} --result <总结> --paths <改动的文件>`,
    "  2. 拆成更小的任务",
    `  3. 需求本身有问题就改需求，再运行 knit task ready ${taskId}；进入次数从头数`,
    `  4. 用户决定带理由接受：knit task close ${taskId} --result <总结> --reason <理由>`,
  ];
}

/** 一次执行的报告，交接时用。 */
function reportOf(root: string, run: TaskRun): HandoffReport {
  const path = resolve(root, RUNS_DIR, run.id, RUN_FILES.reportFile);
  return {
    stage: run.stage,
    executor: run.executor, verdict: run.verdict, failure: run.failure,
    path,
    changedPaths: run.changedPaths,
    text: existsSync(path) ? readFileSync(path, "utf8") : "报告原文不在这台机器上。",
  };
}
