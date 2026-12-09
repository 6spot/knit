import { liveCoordinator, type RunRound, readSessionFile, readSessionNotice } from "./run-files.js";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { HOST_SPECS, type DispatchMode } from "../contracts/host.js";
import { RUN_FILES, RUNS_DIR, RUNTIME_DIR, type TaskRecord } from "../contracts/task.js";
import { PITFALLS_PATH } from "../domain/pitfalls.js";
import { batchOf, effectiveBatchMembers, lastPassedReview, nextStep, sessionStage } from "../domain/progress.js";
import { attentionSummary, verificationEvidence } from "../domain/report.js";
import { standardsForStage, type Standard } from "../domain/standards.js";
import { currentStatus, type TaskDocument } from "../domain/task.js";
import { draftReadinessOf } from "../domain/task-requirements.js";
import { selectWorkflow, type WorkflowDefinition } from "../domain/workflow.js";
import { renderStandard } from "./handoff.js";
import { loadStandards, readWorkflow } from "./project-config.js";
import { atomicWrite, readWithVersion } from "../infrastructure/fs.js";
import { gitSync, processIdentities, readProcessRegistration, registeredPid } from "../infrastructure/process.js";
import { startingWorker } from "./run-control.js";
import { arbitrationNotice, limitNotice } from "./run-prepare.js";
import { readTask, shownTaskDirectory, taskCommit, type LoadedTask, type TaskRefusal } from "./task-store.js";
import { existingTaskWorktree, projectCheckout } from "./worktree.js";

export function shownStatus(document: TaskDocument, record: TaskRecord) {
  const status = currentStatus(document, record);
  const stale = status !== document.frontmatter.status;
  const draft = status === "draft" ? draftReadinessOf(document.requirement, document.frontmatter.verification) : null;
  const text = draft !== null ? `draft（${draft.reasons.length ? "待完善" : "待确认"}${stale ? "，确认后改过需求" : ""}）`
    : status === "active" ? `active(${document.frontmatter.stage})` : status;
  return { status, stale, text, draft };
}

export function draftNextAction(draft: ReturnType<typeof draftReadinessOf>, id: string, tools = false): string {
  const command = tools ? `knit_task action=ready taskId=${id}` : `knit task ready ${id}`;
  if (draft.reasons.length) return `${draft.reasons.join("、")}。请先补齐需求，用户确认后运行 ${command}`;
  const assumptions = draft.clarify.assumed ? `，含 ${draft.clarify.assumed} 项未确认假设 [assumed]` : "";
  return `需求已齐备${assumptions}，待用户确认（确认后运行 ${command}）`;
}

/** context、run status 和 run wait 展示同一份状态。 */
export function buildTaskStatus(root: string, dir: string | null, definition: WorkflowDefinition, document: TaskDocument, record: TaskRecord, batchId?: string) {
  const workflow = selectWorkflow(definition, document.frontmatter.workflow);
  if (workflow instanceof Error) return workflow;
  const display = shownStatus(document, record);
  const status = display.status;
  const active = record.runs.find((run) => run.endedAt === null);
  const member = batchId === undefined ? active ?? record.runs.at(-1) : record.runs.find((run) => run.batchId === batchId || run.id === batchId);
  const batch = effectiveBatchMembers(batchOf(record, member)).map((run) => {
    const runDir = join(root, RUNS_DIR, run.id);
    return { run, runDir,
      worker: run.endedAt === null ? readProcessRegistration(join(runDir, RUN_FILES.workerFile)) : null,
      pane: run.endedAt === null ? readProcessRegistration(join(runDir, RUN_FILES.paneFile)) : null };
  });
  const identities = processIdentities(batch.flatMap(({ worker, pane }) => [worker, pane].flatMap((p) => p ? [p.pid] : [])));
  const members = batch.map(({ run, runDir, worker, pane }) => {
    const path = `${RUNS_DIR}/${run.id}/${RUN_FILES.reportFile}`;
    const workerLog = `${RUNS_DIR}/${run.id}/${RUN_FILES.workerLog}`;
    return { run, path, workerLog: existsSync(join(root, workerLog)) ? workerLog : null,
      sessionNotice: readSessionNotice(runDir), sessionFile: run.endedAt === null ? readSessionFile(runDir) : run.sessionFile,
      report: run.endedAt !== null && existsSync(join(root, path)) ? path : null,
      starting: startingWorker(root, document.frontmatter.id, run),
      pane: registeredPid(pane, identities) !== null,
      worker: registeredPid(worker, identities) !== null };
  });
  const worktree = dir === null ? null : existingTaskWorktree(root, dir, record);
  return {
    frontmatter: document.frontmatter, status, statusText: display.text, draft: display.draft, members,
    worktree: dir !== null && record.worktreeEnabled === false ? projectCheckout(root)
      : worktree && existsSync(join(worktree.path, ".git")) ? worktree : null,
    stageName: workflow.stages.find((stage) => stage.id === members[0]?.run.stage)?.name ?? members[0]?.run.stage,
    next: active === undefined && (status === "ready" || status === "active") ? nextStep(workflow, document.frontmatter.verification, record) : null,
    workflow, record,
  };
}

export type SessionTaskStatus = Exclude<ReturnType<typeof buildTaskStatus>, Error>;

export function buildSessionContext(root: string, id?: string, cacheCommit = false) {
  const loaded = id === undefined ? null : readTask(root, id);
  if (loaded?.kind === "refused") return loaded;
  const workflow = loaded === null ? null : readWorkflow(root);
  if (workflow?.workflow === null) return { kind: "refused", problems: workflow.problems } satisfies TaskRefusal;
  const standards = loadStandards(root);
  const discussionStandards = standardsForStage(standards, "discuss");
  if (loaded === null || workflow === null) return { kind: "context", discussion: discussionStandards, task: null } as const;
  const { document, record, stored } = loaded.task;
  const status = buildTaskStatus(root, stored.dir, workflow.workflow, document, record);
  if (status instanceof Error) return { kind: "refused", problems: [status.message] } satisfies TaskRefusal;
  const stage = sessionStage(status.workflow, document.frontmatter.verification, record, status.status);
  // 主会话总有讨论规范；避坑清单只出现一次，取所选任务当前环节的分区。
  const discussion = stage === null || stage === "discuss" ? discussionStandards
    : discussionStandards.filter((standard) => standard.path !== PITFALLS_PATH);
  const discussionPaths = new Set(discussion.map((standard) => standard.path));
  const supplement = stage === null || stage === "discuss" ? null : {
    stage, standards: standardsForStage(standards, stage).filter((standard) => !discussionPaths.has(standard.path)),
  };
  return { kind: "context", discussion, task: {
    dir: shownTaskDirectory(loaded.task), commit: cacheCommit && status.status === "delivered" ? cachedTaskCommit(loaded.task) : taskCommit(loaded.task), status, supplement,
  } } as const;
}

export function readSelectedContext(root: string, id?: string, cacheCommit = false) {
  try {
    return buildSessionContext(root, id, cacheCommit);
  } catch (error) {
    if (id === undefined) throw error;
    return { kind: "refused", problems: [String(error)] } as const;
  }
}

function cachedTaskCommit(task: LoadedTask): string | null {
  const file = join(task.root, RUNTIME_DIR, "task-commits", task.document.frontmatter.id);
  const worktree = existingTaskWorktree(task.root, task.stored.dir, task.record);
  const refs = gitSync(["cat-file", "--batch-check"], task.root, undefined,
    worktree ? `HEAD\nrefs/heads/${worktree.branch}\n` : "HEAD\n");
  const version = JSON.stringify([
    shownTaskDirectory(task), task.stored.versions.task, task.stored.versions.record,
    refs.code === 0 ? refs.stdout : null,
  ]) + "\n";
  const cached = readWithVersion(file)?.data.toString();
  if (cached?.startsWith(version)) return cached.slice(version.length) || null;
  const commit = taskCommit(task);
  atomicWrite({ path: file, data: Buffer.from(version + (commit ?? "")) });
  return commit;
}

function runLines(task: SessionTaskStatus, member: SessionTaskStatus["members"][number], mode?: DispatchMode): string[] {
  const run = member.run;
  const dir = `${RUNS_DIR}/${run.id}`;
  const agent = `Agent: ${run.agent}`;
  const cancel = mode === "tools" ? `knit_run（action=cancel，taskId=${task.frontmatter.id}）` : `knit run cancel ${task.frontmatter.id}`;
  if (run.endedAt !== null) {
    return [
      `上一次: ${task.stageName}（${run.id}）`,
      run.failure !== null ? `失败: ${run.failure}` : run.verdict !== null ? `结论: ${run.verdict}` : "结果: 正常结束",
      ...(run.failure !== null && member.workerLog !== null ? [`日志: ${member.workerLog}`] : []),
      ...(member.report === null || run.batchId ? [] : [`报告: ${member.report}`]),
      ...(member.sessionNotice && run.sessionFile ? [`会话记录: ${run.sessionFile}`] : []),
      `改动文件: ${run.changedPaths.length} 个`,
      agent,
    ];
  }
  if (member.starting) return [`正在启动: ${task.stageName}（${run.id}）`, agent];
  return !member.worker
    ? [
        `执行 ${run.id} 的进程已经不在了，没有正常结束；运行 ${cancel} 记为失败`,
        agent,
        ...(member.workerLog === null ? [] : [`日志: ${member.workerLog}`]),
        ...(member.pane
          ? [`窗格: Rex 里标着 knit ${run.id} 的浮动窗格还开着，执行者还在里面；${mode === "tools" ? "knit_run 的 cancel" : "knit run cancel"} 会把它一起停掉`]
          : []),
      ]
    : [
        `正在跑: ${task.stageName}（${run.id}），开始于 ${run.startedAt}`,
        `会话记录: ${member.sessionFile ?? `${dir}/session/`}`,
        agent,
        ...(member.pane ? [`窗格: Rex 里标着 knit ${run.id} 的浮动窗格（最小化着）`] : []),
      ];
}

export function cliDispatchMode(): DispatchMode {
  const host = process.env.KNIT_HOST || (process.env.PI_CODING_AGENT === "true" && process.env.KNIT_PI_EXECUTOR !== "1" ? "pi" : undefined);
  return HOST_SPECS.find((spec) => spec.id === host)?.dispatchMode ?? "external";
}

export function nextActions(task: SessionTaskStatus, dispatchMode?: DispatchMode): string[] {
  const id = task.frontmatter.id;
  const status = task.status;
  const tools = dispatchMode === "tools";
  if (task.draft !== null) return [draftNextAction(task.draft, id, tools)];
  if (status === "done") return [`用户授权后交付（${tools ? `knit_deliver taskId=${id}` : `knit deliver ${id}`}）`];
  if (status === "delivered" || status === "cancelled") return [`任务已结束，可取消选中（${tools ? "knit_task action=use，省略 taskId" : "knit context --unuse"}）`];
  const step = task.next;
  if (step === null || step.kind === "running") return [];
  if (step.kind === "arbitrate") {
    const notice = arbitrationNotice(id, step);
    if (tools) notice[notice.length - 1] = `主会话汇总后用 knit_run action=start taskId=${id}，在 instruction 中填写修改指令，可用 stage 指定环节。`;
    if (dispatchMode === "native") notice[notice.length - 1] = `主会话汇总各成员报告，使用当前宿主自身工具与原生子 Agent 完成${step.stage.name}环节和独立检查。`;
    return [notice.join("\n")];
  }
  if (step.kind === "close") {
    if (task.frontmatter.verification === "independent" && lastPassedReview(task.record) === undefined) {
      return [
        tools
          ? `未经过 Knit 独立审查；核对后带说明结单（knit_task action=close taskId=${id} result=<总结> reason=<说明>），或无需修复时取消（knit_task action=cancel taskId=${id} reason=<原因>）`
          : `未经过 Knit 独立审查；核对后带说明结单（knit task close ${id} --result <总结> --reason <说明>），或无需修复时取消（knit task cancel ${id} --reason <原因>）`,
      ];
    }
    return [`核对之后运行 ${tools ? `knit_task action=close taskId=${id} result=<总结>` : `knit task close ${id} --result <总结>`}`];
  }
  if (step.kind === "limit") return limitNotice(id, task.workflow, task.record, step);
  if (dispatchMode === "native") {
    const close = `knit task close ${id} --result <总结>`;
    const finish = task.frontmatter.verification === "independent" && lastPassedReview(task.record) === undefined
      ? `原生独立检查通过后，运行 ${close} --reason <原生独立检查说明>`
      : `完成后运行 ${close}`;
    return [`使用当前宿主自身工具与原生子 Agent 完成${step.stage.name}环节。${finish}`];
  }
  return [`派发${step.stage.name}环节（${tools ? `knit_run action=start taskId=${id}` : `knit run start ${id}`}）`];
}

export function roundStages(task: SessionTaskStatus, round?: RunRound | null) {
  if (!round) return [];
  const batches = Map.groupBy(task.record.runs.filter((run) => round.runIds.includes(run.id)), (run) => run.batchId ?? run.id);
  return [...batches.values()].map((batch) => {
    const stage = batch[0]!.stage;
    const name = task.workflow.stages.find((item) => item.id === stage)?.name ?? stage;
    const results = [...new Set(batch.flatMap((run) => run.failure ? ["失败"] : run.verdict ?? []))];
    return { stage, name, results, runIds: batch.map((run) => run.id) };
  });
}

export function roundLines(task: SessionTaskStatus, round?: RunRound | null) {
  if (!round) return [];
  const chain = roundStages(task, round).map(({ name, results }) => name + (results.length ? `(${results.join("/")})` : ""));
  const lines = chain.length > 1 ? [`环节链: ${chain.join(" → ")}`] : [];
  if (round.stop === null) return [...lines, liveCoordinator(round) === null ? "推进停止: 协调进程意外退出" : `连续推进: 第 ${chain.length} 个环节`];
  if (["close", "limit", "arbitrate", "blocked"].includes(round.stop)) return lines;
  if (chain.length === 1 && (task.members.some(({ run }) => run.failure === round.stop) || round.stop === "执行尚未结算")) return lines;
  return [...lines, `推进停止: ${round.stop}`];
}

export function statusLines(task: SessionTaskStatus, dispatchMode?: DispatchMode): string[] {
  return [
    `任务: ${task.frontmatter.title}（${task.frontmatter.id}）`,
    `工种: ${task.workflow.id}`,
    `状态: ${task.statusText}`,
    ...(task.worktree === null ? [] : [`${task.record.worktreeEnabled === false ? "项目当前检出" : "Worktree"}: ${task.worktree.path}（${task.worktree.branch}）`]),
    ...(task.members.length ? task.members.flatMap((member) => [
      ...(member.run.batchId ? [`执行器: ${member.run.executor ?? member.run.id}`] : []),
      ...(member.run.batchId && member.report !== null ? [`报告: ${member.report}`] : []),
      ...runLines(task, member, dispatchMode),
      ...(member.sessionNotice ? [member.sessionNotice] : []),
    ]) : ["还没有派发过"]),
    ...(task.members.some(({ run }) => run.endedAt === null) ? [] : nextActions(task, dispatchMode).map((line, index) => index === 0 ? `下一步: ${line}` : line)),
  ];
}

/** 只在 Pi 的后台 wait 返回时读本批报告。单次先提示接手动作，批次把报告留在对应成员下面。 */
export async function piNoticeLines(root: string, task: SessionTaskStatus): Promise<string[]> {
  const id = task.frontmatter.id;
  const label = `任务：${task.frontmatter.title ? `${task.frontmatter.title}（${id}）` : id}`;
  const query = `knit run status ${id}`;
  const batch = task.members.length > 1;
  const members = await Promise.all(task.members.map(async (member) => {
    const run = member.run;
    const report = member.report === null ? null : await readFile(join(root, member.report), "utf8").catch(() => null);
    const evidence = report !== null && run.failure === null ? verificationEvidence(report) : null;
    const attention = report !== null && run.failure === null && run.verdict !== null ? attentionSummary(report) : "";
    const name = batch ? run.executor ?? run.id : task.stageName;
    const result = [`${name}（${run.agent}，${run.id}）：${noticeResult(member)}`, ...(evidence ? [`依据：${evidence}`] : []),
      ...(attention ? [`留意：${attention}`] : [])];
    const locations = [
      ...(report === null ? [] : [`报告：${member.report}`]),
      ...(member.workerLog && (report === null || run.failure !== null) ? [`日志：${member.workerLog}`] : []),
      ...(member.pane ? [`Rex 窗格：knit ${run.id}`] : []),
      ...(report === null && member.workerLog === null && member.sessionFile && existsSync(resolve(root, member.sessionFile)) ? [`会话记录：${member.sessionFile}`] : []),
    ];
    return { result, locations: locations.length ? locations : [`查询：${query}`] };
  }));
  const next = `主会话下一步：${noticeAction(task, query)}`;
  if (!members.length) return [label, "尚未收到执行结果。", next];
  if (!batch) return [label, ...members[0]!.result, next, ...members[0]!.locations];
  const ended = task.members.every(({ run }) => run.endedAt !== null);
  return [label, `${task.stageName}：${ended ? "整批已结束" : "整批尚未结算"}（${members.length} 位执行者）`, next,
    ...members.flatMap(({ result, locations }) => [...result, ...locations])];
}

function noticeResult(member: SessionTaskStatus["members"][number]): string {
  const run = member.run;
  if (run.endedAt === null) return member.worker || member.starting ? "尚未收到执行结果" : "执行进程已退出，尚未结算";
  if (run.failure !== null) return `执行失败。${run.failure}`;
  if (run.verdict === null) return "正常结束";
  if (run.verdict === "pass") return "审查通过";
  if (run.verdict === "changes_requested") return "要求修改（changes_requested）";
  if (run.verdict === "blocked") return "审查受阻（blocked）";
  return `结论为 ${run.verdict}`;
}

function noticeAction(task: SessionTaskStatus, query: string): string {
  const id = task.frontmatter.id;
  const active = task.members.filter(({ run }) => run.endedAt === null);
  if (active.length && active.every((member) => !member.worker && !member.starting)) return `核对进程诊断后运行 knit run cancel ${id} 结算。`;
  if (active.length || !task.members.length) return `运行 ${query} 核对任务状态。`;
  if (task.next?.kind === "arbitrate") {
    const differs = new Set(task.members.map((member) => noticeResult(member))).size > 1;
    return `核对各成员的结论和报告${differs ? "并裁决分歧" : "后作出裁决"}，再用 knit_run action=start taskId=${id} 派发，在 instruction 中填写裁决，可用 stage 指定环节。`;
  }
  if (task.next?.kind === "limit") return `${task.next.stage.name}环节已达返工上限，运行 ${query} 查看各轮记录和收尾选项。`;
  const action = nextActions(task, "tools")[0] ?? `运行 ${query} 核对任务状态。`;
  return task.members.some(({ run }) => run.failure !== null) ? `核对失败原因后，${action}` : action;
}

type SessionContext = Extract<ReturnType<typeof buildSessionContext>, { kind: "context" }>;

export function contextLines(context: SessionContext, dispatchMode?: DispatchMode): string[] {
  const supplement = context.task?.supplement;
  return [
    ...standardLines("discuss", context.discussion),
    ...taskContextLines(context.task, dispatchMode),
    ...(supplement?.standards.length ? standardLines(supplement.stage, supplement.standards) : []),
  ];
}

export function contextBlocks(context: SessionContext, dispatchMode?: DispatchMode) {
  const supplement = context.task?.supplement;
  const pitfalls = (supplement?.standards ?? context.discussion).find((standard) => standard.path === PITFALLS_PATH);
  const supplemental = supplement?.standards.filter((standard) => standard.path !== PITFALLS_PATH) ?? [];
  return {
    discussion: standardLines("discuss", context.discussion.filter((standard) => standard.path !== PITFALLS_PATH)).join("\n"),
    status: taskContextLines(context.task, dispatchMode).join("\n"),
    supplement: supplement != null && supplemental.length > 0 ? standardLines(supplement.stage, supplemental).join("\n") : "",
    pitfalls: pitfalls === undefined ? "" : renderStandard(pitfalls),
  };
}

function taskContextLines(task: SessionContext["task"], dispatchMode?: DispatchMode): string[] {
  return task === null ? [] : [
    ...statusLines(task.status, dispatchMode),
    `目录: ${task.dir}`,
    ...(task.commit === null ? [] : [`提交: ${task.commit}`]),
  ];
}

function standardLines(stage: string, standards: readonly Standard[]): string[] {
  if (standards.length === 0) return [`规范（${stage} 环节）: 没有`];
  return [`规范（${stage} 环节）:`, standards.map(renderStandard).join("\n\n")];
}
