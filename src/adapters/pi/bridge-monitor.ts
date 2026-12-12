import { join } from "node:path";
import { readActivity } from "../../application/run-activity.js";
import { recordedProcess } from "../../infrastructure/process.js";
import { readRound } from "../../application/run-files.js";
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { canSkipHostCommand, type RunAction } from "../../application/host-command.js";
import { findTask } from "../../application/task-store.js";
import { RUN_FILES, RUN_ID_PATTERN, RUNS_DIR, type TaskRun } from "../../contracts/task.js";
import { batchOf } from "../../domain/progress.js";
import type { Context, Pi, PiText, WidgetFactory } from "./bridge-context.js";
import { startKnit, waitingHint, type CommandResult } from "./bridge-tools.js";

export interface RunNotice {
  customType: "knit.run-ended" | "knit.run-stalled";
  details: { taskId: string; notificationId: string };
  content: string;
  display: true;
}

interface PendingNotice {
  message: RunNotice;
  retried: boolean;
  retryRequested?: boolean;
}

const steer = { deliverAs: "steer", triggerTurn: true } as const;

export type RunMonitor = ReturnType<typeof registerMonitor>;

export function registerMonitor(pi: Pi, root: string, Text?: PiText) {
  // 正在等执行结束的 knit run wait，按任务 id 记。派发成功时才启动：这个函数可能在没有会话的调用里运行。
  const waiting = new Map<string, BatchWait>();
  const usageByTask = new Map<string, () => boolean>();
  const recordUsage = (taskId: string) => {
    if (usageByTask.get(taskId)?.()) usageByTask.delete(taskId);
  };
  const pending = new Map<string, PendingNotice>();
  const shellCalls = new Map<string, { run: RunAction; finish: (success: boolean, lines?: string[], ctx?: Context, needsReceipt?: boolean) => boolean }[]>();
  const session = { closed: false, checkAfterCompaction: false };
  const widget: {
    observed?: ObservedTask;
    ui?: Context["ui"];
    timer?: NodeJS.Timeout;
    component?: ReturnType<WidgetFactory> & { update(status: string): void };
  } = {};
  const refreshStatus = (ui: Context["ui"]) => {
    const tasks: RunningTask[] = [...waiting.values()].map((wait) => {
      try {
        const round = wait.firstId && readRound(root, wait.firstId);
        if (!round || round.runIds.length < 2) return wait;
        const runs = findTask(root, wait.taskId, { includeWorktrees: false })?.record?.runs.filter((run) => round.runIds.includes(run.id)) ?? [];
        const count = new Set(runs.map((run) => run.batchId ?? run.id)).size;
        return count > 1 ? { ...wait, stage: `${runs.at(-1)!.stage} · 第 ${count} 个环节` } : wait;
      } catch {
        return wait;
      }
    });
    if (widget.observed) tasks.push(widget.observed);
    const status = runningStatus(tasks);
    if (status && widget.ui === ui && widget.component) {
      widget.component.update(status);
      return;
    }
    if (status && !ui?.setWidget) return;
    clearInterval(widget.timer);
    delete widget.timer;
    widget.component?.dispose();
    if (widget.ui && widget.ui !== ui) widget.ui.setWidget?.("knit", undefined);
    widget.ui = ui;
    if (!status) {
      ui?.setWidget?.("knit", undefined);
      delete widget.ui;
      return;
    }
    ui?.setWidget?.("knit", (tui, theme) => {
      const text = Text && new Text("", 1, 0);
      const state = { status, frame: 0 };
      const animation = setInterval(() => {
        state.frame = (state.frame + 1) % frames.length;
        tui.requestRender();
      }, 80).unref();
      const component = {
        render(width: number) {
          const frame = frames[state.frame]!;
          const line = `${theme.fg?.("accent", frame) ?? frame} ${state.status}`;
          if (!text) return [` ${line}`, ""];
          text.setText(line);
          return [...text.render(width), ""];
        },
        invalidate: () => text?.invalidate(),
        update(next: string) {
          if (state.status === next) return;
          state.status = next;
          tui.requestRender();
        },
        dispose() {
          clearInterval(animation);
          if (widget.component === component) delete widget.component;
        },
      };
      widget.component = component;
      return component;
    }, { placement: "aboveEditor" });
    widget.timer = setInterval(() => refreshStatus(ui), 15_000).unref();
  };
  const trackRun = (action: RunAction["action"] | "status", taskId: string, member = false) => {
    const batch = action === "cancel" ? waiting.get(taskId) : undefined;
    const cancel = batch && Promise.withResolvers<void>();
    if (batch && cancel) {
      const barrier = Promise.all([batch.cancel, cancel.promise]);
      batch.cancel = barrier;
      void barrier.then(() => { if (batch.cancel === barrier) delete batch.cancel; });
    }
    return (ok: boolean, lines: string[] = [], ctx?: Context, needsReceipt = false) => {
      const receipt = ok && action === "start" ? parseDispatchReceipt(lines, taskId) : undefined;
      const success = ok && (!needsReceipt || (action === "start" ? !!receipt : lines.some((line) =>
        line.includes(`（${taskId}）的执行 `) || line.includes(`（${taskId}）的连续推进`))));
      if (success && action === "cancel" && !member && !session.closed && (!batch || waiting.get(taskId) === batch)) {
        recordUsage(taskId);
        stopWaiting(waiting, taskId);
        if (widget.observed?.taskId === taskId) delete widget.observed;
        refreshStatus(ctx?.ui);
      }
      cancel?.resolve();
      if (success && !session.closed && action === "start") {
        if (widget.observed?.taskId === taskId) delete widget.observed;
        recordUsage(taskId);
        const charge = pi.appendUsage && ctx && usageForDispatch(root, pi, ctx, taskId, receipt);
        if (charge) usageByTask.set(taskId, charge);
        notifyWhenEnded(root, pi, waiting, pending, taskId, receipt, ctx?.sessionManager, () => refreshStatus(ctx?.ui), () => recordUsage(taskId));
      }
      return success;
    };
  };

  pi.on("tool_call", async (event) => {
    if (event.toolName !== "bash" || typeof event.input.command !== "string") return;
    if (canSkipHostCommand(event.input.command)) return;
    const checked = await startKnit(root, ["hook", "pi", "tool-call"], process.env,
      JSON.stringify({ name: "bash", input: event.input })).result;
    if (checked.code !== 0) return { block: true, reason: checked.stderr.trimEnd() };
    const response = parseHookResult(checked.stdout);
    if (!response) return { block: true, reason: "Knit 命令检查返回了无效结果。" };
    event.input.command = response.command;
    if (response.runActions?.length && !session.closed) {
      shellCalls.set(event.toolCallId, response.runActions.map((run) => ({ run, finish: trackRun(run.action, run.taskId, run.member) })));
    }
  });

  pi.on("tool_result", (event, ctx) => {
    const calls = shellCalls.get(event.toolCallId);
    if (!calls || event.toolName !== "bash") return;
    shellCalls.delete(event.toolCallId);
    const lines = event.content.flatMap((part) => part.text?.split("\n") ?? []);
    const started = calls.map(({ run, finish }) => {
      return finish(!event.isError, lines, ctx, run.needsReceipt) && run.action === "start";
    });
    if (started.includes(true)) {
      // Pi 替换显示内容时会清除未随结果返回的 structuredContent。
      return { content: [...event.content, { type: "text", text: waitingHint }], structuredContent: event.structuredContent };
    }
  });
  // 被其他扩展拦下或在执行前中止的调用只收到 tool_execution_end。
  pi.on("tool_execution_end", ({ toolCallId }) => {
    shellCalls.get(toolCallId)?.forEach(({ finish }) => finish(false));
    shellCalls.delete(toolCallId);
  });

  pi.on("message_end", ({ message }) => {
    if (message.role === "custom") pending.delete(notificationId(message));
  });
  const recover = (ctx: Context) => {
    if (!pending.size) return;
    const recorded = new Set(ctx.sessionManager.getBranch().filter((entry) => entry.type === "custom_message").map(notificationId));
    pending.forEach((notice, id) => {
      if (recorded.has(id)) {
        pending.delete(id);
        return;
      }
      if (notice.retried) return;
      if (notice.message.customType === "knit.run-stalled") {
        notice.retryRequested = true;
        return;
      }
      notice.retried = true;
      pi.sendMessage(notice.message, steer);
    });
    waiting.forEach((batch) => batch.watch?.check(ctx.sessionManager.getSessionId()));
  };
  pi.on("agent_settled", (event, ctx) => {
    if (event.aborted || session.checkAfterCompaction) recover(ctx);
    session.checkAfterCompaction = false;
  });
  pi.on("session_compact", (event, ctx) => {
    // Pi 的阈值和溢出压缩会继续消费原队列，等该次运行结束再核对遗漏。
    if (event.reason === "threshold" || event.reason === "overflow") {
      session.checkAfterCompaction = pending.size > 0;
      return;
    }
    recover(ctx);
  });

  // 会话重新加载或重开之后不接着等：结果在下一轮的上下文里能看到，也可以用 status 查。
  pi.on("session_shutdown", async (_event, ctx) => {
    session.closed = true;
    usageByTask.clear();
    pending.clear();
    shellCalls.forEach((calls) => calls.forEach(({ finish }) => finish(false)));
    shellCalls.clear();
    [...waiting.keys()].forEach((taskId) => stopWaiting(waiting, taskId));
    delete widget.observed;
    refreshStatus(ctx.ui);
  });
  return {
    trackRun,
    isWaiting: (taskId: string) => waiting.has(taskId),
    observe(ui: Context["ui"], taskId: string | null, status: string) {
      if (session.closed) return;
      widget.observed = taskId && !waiting.has(taskId) ? observedTask(taskId, status, widget.observed) : undefined;
      refreshStatus(ui);
    },
  };
}

function notificationId(message: { customType?: string; details?: unknown }): string {
  const details = message.details;
  if ((message.customType !== "knit.run-ended" && message.customType !== "knit.run-stalled") || !details || typeof details !== "object" || !("notificationId" in details)) return "";
  return typeof details.notificationId === "string" ? details.notificationId : "";
}

function parseHookResult(stdout: string): { command: string; runActions?: RunAction[] } | undefined {
  try {
    const result = JSON.parse(stdout);
    if (typeof result?.command !== "string") return;
    if (result.runActions !== undefined && !(Array.isArray(result.runActions) && result.runActions.every((run: Partial<RunAction> | null) =>
      run && (run.action === "start" || run.action === "cancel") && typeof run.taskId === "string" && (run.member === undefined || run.member === true) && (run.needsReceipt === undefined || run.needsReceipt === true)))) return;
    return result;
  } catch {
    return;
  }
}

interface RunningTask {
  taskId: string;
  stage?: string;
  startedAt: number;
}

function observedTask(taskId: string, status: string, previous?: ObservedTask): ObservedTask | undefined {
  const active = /^正在(?:跑|启动): (.+)（([^（）\r\n]+)）(?:，开始于 (\S+))?$/m.exec(status);
  if (!active) return;
  const runId = active[2]!;
  const start = Date.parse(active[3] ?? "");
  return { taskId, stage: active[1], runId, startedAt: Number.isFinite(start) ? start
    : previous?.runId === runId ? previous.startedAt : Date.now() };
}

type ObservedTask = RunningTask & { runId: string };

const frames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

function runningStatus(tasks: RunningTask[]): string | undefined {
  const first = tasks[0];
  if (!first) return;
  const minutes = Math.floor((Date.now() - Math.min(...tasks.map((task) => task.startedAt))) / 60_000);
  const duration = minutes < 1 ? "<1m" : `${minutes}m`;
  if (tasks.length === 1) return `Knit: 执行中 ${first.taskId}${first.stage ? ` ${first.stage}` : ""} · ${duration}`;
  return `Knit: ${tasks.length} 个任务执行中 · ${duration}（${tasks.map((task) => task.taskId).join(", ")}）`;
}

interface BatchWait extends RunningTask {
  firstId?: string;
  child: ChildProcess;
  cancel?: Promise<unknown>;
  watch?: ReturnType<typeof watchStalls>;
}

interface DispatchReceipt {
  title: string;
  dispatch: string;
  stage: string;
  runId?: string;
}

function parseDispatchReceipt(lines: string[], taskId: string): DispatchReceipt | undefined {
  const prefix = "已派发 ";
  const delimiter = `（${taskId}）：`;
  const line = lines.find((line) => line.startsWith(prefix) && line.includes(delimiter));
  if (!line) return;
  const boundary = line.lastIndexOf(delimiter);
  const dispatch = line.slice(boundary + delimiter.length);
  const run = [...dispatch.matchAll(/（([^（）]+)）/g)].find((match) => RUN_ID_PATTERN.test(match[1]!));
  return { title: line.slice(prefix.length, boundary), dispatch, stage: dispatch.slice(0, run?.index), runId: run?.[1] };
}

function watchStalls(root: string, pi: Pi, batch: BatchWait, receipt: DispatchReceipt, manager: Context["sessionManager"], pending: Map<string, PendingNotice>) {
  const owner = manager.getSessionId();
  const { taskId, firstId } = batch;
  const sent = new Map<string, { segment: string; id: string }>();
  let stopped = false;
  const forget = (runId: string) => {
    const previous = sent.get(runId);
    if (previous) pending.delete(previous.id);
    sent.delete(runId);
  };
  const check = (sessionId = owner) => {
    if (stopped || batch.cancel || sessionId !== owner || batch.child.exitCode !== null || batch.child.signalCode !== null) return;
    try {
      if (manager.getSessionId() !== owner) return;
      const task = findTask(root, taskId, { includeWorktrees: false })?.record;
      if (!task) return;
      const round = readRound(root, firstId!);
      const members = round ? task.runs.filter((run) => round.runIds.includes(run.id)) : batchOf(task, task.runs.find((run) => run.id === firstId));
      const active = members.filter((run) => run.endedAt === null);
      for (const id of sent.keys()) if (!active.some((run) => run.id === id)) forget(id);
      for (const run of active) {
        try {
          const dir = join(root, RUNS_DIR, run.id);
          const activity = readActivity(dir);
          const previous = sent.get(run.id);
          if (previous && activity && previous.segment !== activity.segment) forget(run.id);
          if (!activity?.reason) continue;
          const prior = sent.get(run.id);
          const retry = prior && pending.get(prior.id);
          if (prior && (!retry?.retryRequested || retry.retried)) continue;
          if (!recordedProcess(join(dir, RUN_FILES.workerFile))) continue;
          if (retry) {
            retry.retried = true;
            if (manager.getBranch().some((entry) => entry.type === "custom_message" && notificationId(entry) === retry.message.details.notificationId)) {
              pending.delete(retry.message.details.notificationId);
              continue;
            }
            pi.sendMessage(retry.message, steer);
            continue;
          }
          const id = randomUUID();
          const message: RunNotice = {
            customType: "knit.run-stalled", details: { taskId, notificationId: id }, display: true,
            content: [
              `任务：${receipt.title}（${taskId}）`,
              `环节：${run.stage}（${run.id}）仍在运行，Knit 继续等待。`,
              activity.reason,
              `请向用户说明情况，查看 Rex 窗格或运行 knit run status ${taskId} 核查。保留原等待，勿自动输入、重试、切换模型或取消。`,
              `诊断目录：${RUNS_DIR}/${run.id}/`,
            ].join("\n"),
          };
          sent.set(run.id, { segment: activity.segment, id });
          pending.set(id, { message, retried: false });
          pi.sendMessage(message, steer);
        } catch { /* 单个成员的观察或提醒失败不影响其余成员。 */ }
      }
    } catch { /* 原 wait 仍负责结束通知。 */ }
  };
  const timer = setInterval(check, 5_000).unref();
  return { check, stop() {
    stopped = true;
    clearInterval(timer);
    sent.forEach((_, id) => forget(id));
  } };
}

/** run wait 等到整批成员入账，stdout 包含各自的报告路径和结果。每次派发只启动一个等待进程。 */
function notifyWhenEnded(root: string, pi: Pi, waiting: Map<string, BatchWait>, pending: Map<string, PendingNotice>, taskId: string, receipt: DispatchReceipt | undefined, manager: Context["sessionManager"] | undefined, refreshStatus: () => void, recordUsage: () => void): void {
  // 上一批可能已结算而 wait 回调还未执行。
  stopWaiting(waiting, taskId);
  const wait = startKnit(root, ["run", "wait", taskId, "--pi-notice"]);
  const batch: BatchWait = { taskId, firstId: receipt?.runId, stage: receipt?.stage, startedAt: Date.now(), child: wait.child };
  waiting.set(taskId, batch);
  if (receipt?.runId && manager) batch.watch = watchStalls(root, pi, batch, receipt, manager, pending);
  refreshStatus();
  void wait.result.then(async (ended) => {
    batch.watch?.stop();
    // 等待与整批取消可能同时结束，先让取消结果决定是否通知。
    if (batch.cancel) await batch.cancel;
    if (waiting.get(taskId) !== batch) return;
    waiting.delete(taskId);
    refreshStatus();
    recordUsage();
    const message: RunNotice = {
      customType: "knit.run-ended", details: { taskId, notificationId: randomUUID() }, display: true,
      content: ended.code === 0 ? ended.stdout.trimEnd() : waitErrorNotice(taskId, receipt, ended),
    };
    pending.set(message.details.notificationId, { message, retried: false });
    pi.sendMessage(message, steer);
  });
}

/** 绑定派发时的批次。通知重发只重发正文，已入账的模型分组可从宿主原生条目辨认。 */
function usageForDispatch(root: string, pi: Pi, ctx: Context, taskId: string, receipt?: DispatchReceipt): (() => boolean) | undefined {
  const record = () => {
    try { return findTask(root, taskId, { includeWorktrees: false })?.record; }
    catch { return null; }
  };
  const runId = receipt?.runId ?? record()?.runs.at(-1)?.id;
  if (!runId) return;
  const manager = ctx.sessionManager;
  const owner = manager.getSessionId();
  return () => {
    if (manager.getSessionId() !== owner) return true;
    const task = record();
    if (!task) return false;
    const round = readRound(root, runId);
    const members = round ? task.runs.filter((run) => round.runIds.includes(run.id)) : batchOf(task, task.runs.find((run) => run.id === runId));
    appendBatchUsage(pi, manager, taskId, members);
    // worker 消失时，wait 可以先于 run cancel 的最终结算返回。
    return members.every((run) => run.endedAt !== null);
  };
}

export function appendBatchUsage(pi: Pick<Pi, "appendUsage">, manager: Context["sessionManager"], taskId: string, members: readonly TaskRun[]): void {
  if (!pi.appendUsage) return;
  const entries = manager.getEntries?.() ?? manager.getBranch();
  const known = new Set(entries.filter((entry) => entry.type === "usage" && entry.kind === "knit")
    .map((entry) => JSON.stringify([entry.note, entry.provider, entry.model])));
  members.forEach((run) => {
    if (!run.endedAt) return;
    const note = `${taskId} ${run.stage} ${run.id}`;
    run.usage?.forEach((group) => {
      const key = JSON.stringify([note, group.provider, group.model]);
      if (known.has(key)) return;
      try {
        pi.appendUsage!({ ...group, kind: "knit", note });
        known.add(key);
      } catch { /* 单组记账失败仍须发送唤醒消息。 */ }
    });
  });
}

function waitErrorNotice(taskId: string, receipt: DispatchReceipt | undefined, ended: CommandResult): string {
  return [
    `任务：${receipt?.title ? `${receipt.title}（${taskId}）` : taskId}`,
    `${receipt?.dispatch || "执行"}：尚未收到执行结果。`,
    `主会话下一步：运行 knit run status ${taskId} 核对任务状态。`,
    `等待命令报错：${ended.stderr.trimEnd() || ended.stdout.trimEnd() || `退出码 ${ended.code}`}`,
  ].join("\n");
}

/** 先从表里去掉再杀：它退出时已经不在表里，不会发消息。 */
function stopWaiting(waiting: Map<string, BatchWait>, taskId: string): void {
  const batch = waiting.get(taskId);
  waiting.delete(taskId);
  batch?.watch?.stop();
  batch?.child.kill();
}

