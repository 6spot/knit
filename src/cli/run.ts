import { currentRound, liveCoordinator } from "../application/run-files.js";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { Option, type Command } from "commander";
import { coordinate } from "../application/run-coordinator.js";
import { shownTaskDirectory } from "../application/task-store.js";
import type { DispatchCommands } from "../application/run-control.js";
import { cancelRun, startRun, waitRun } from "../application/run-control.js";
import { loadConfig } from "../application/project-config.js";
import { executeRun, readResume } from "../application/run-execute.js";
import { RUN_ID_PATTERN } from "../contracts/task.js";
import { THINKING_LEVELS } from "../contracts/workflow.js";
import { buildTaskStatus, cliDispatchMode, nextActions, piNoticeLines, roundLines, roundStages, statusLines } from "../application/session-context.js";
import { isPositiveInteger, withDirOption, fail, knitRoot, loadTask, loadWorkflow, taskLabel } from "./shared.js";

async function waitForRun(dir: string, id: string, timeout?: number, piNotice = false): Promise<string[] | null> {
  const root = knitRoot(dir);
  if (root === null) return null;
  const waited = await waitRun(root, id, undefined, timeout === undefined ? undefined : Date.now() + timeout * 1000);
  if (waited.task === null || waited.workflow === null) {
    fail(waited.problems);
    return null;
  }
  const status = buildTaskStatus(root, waited.task.dir, waited.workflow, waited.task.document, waited.task.record, waited.batchId);
  if (status instanceof Error) {
    fail([status.message]);
    return null;
  }
  const summary = roundLines(status, waited.round);
  if (piNotice) return [...await piNoticeLines(root, status), ...summary];
  const lines = [...statusLines(status, cliDispatchMode()), ...summary];
  return waited.timedOut ? [...lines, `等待 ${timeout} 秒后批次仍在运行，可再次运行 knit run wait ${id}`] : lines;
}

async function dispatchCommands(root: string, id: string): Promise<DispatchCommands> {
  const { builtinAgents } = await import("../adapters/agents.js");
  return {
    checkAgent: (agent, capabilities, worktree) => builtinAgents[agent].checkDispatch?.(root, worktree.path, worktree.branch, capabilities) ?? null,
    workspaceCopies: (agent) => {
      const entry = builtinAgents[agent];
      return "workspaceCopies" in entry ? entry.workspaceCopies : undefined;
    },
    workerCommand: (run) => [process.execPath, process.argv[1]!, "run", "worker", run.id, "--task", id,
      ...(run.model === null ? [] : ["--model", run.model]), ...(run.thinking === null ? [] : ["--thinking", run.thinking]), "--dir", root],
  };
}

export function registerRunCommands(program: Command): void {
  const run = program.command("run").description("派发环节的执行者");

  withDirOption(run
    .command("start <id>")
    .description("连续推进任务工作流；首环节准备完成后返回")
    .option("--step", "仅执行下一个环节")
    .addOption(new Option("--instruction <文本>", "主会话的裁决或修改清单").conflicts("instructionFile"))
    .option("--instruction-file <文件>", "读取主会话修改指令")
    .option("--fresh", "强制使用全新会话和完整交接")
    .option("--stage <环节>", "主会话裁决时指定派发环节")
    .option("--executor <id...>", "并行审查待裁决且工作区未变更时仅补跑指定未通过成员")
    .option("--model <模型>", "这一次用的模型（Pi 用 provider/模型，agy 用模型 ID）")
    .option("--thinking <等级>", `这一次用的思考等级：${THINKING_LEVELS.join("、")}`))
    .action(async (id: string, options: { step?: boolean; model?: string; thinking?: string; instruction?: string; instructionFile?: string; fresh?: boolean; stage?: string; executor?: string[]; dir: string }) => {
      const root = knitRoot(options.dir);
      if (root === null) return;
      const { config, problems } = loadConfig(root);
      if (config === null) return fail(problems);
      const workflow = loadWorkflow(root);
      if (workflow === null) return;
      if (options.instructionFile !== undefined && !statSync(options.instructionFile, { throwIfNoEntry: false })?.isFile()) {
        return fail([`读不到修改指令：--instruction-file 需要已有的普通文件：${options.instructionFile}`]);
      }
      const { builtinAgents, sessionAgentName } = await import("../adapters/agents.js");
      const sessionAgent = sessionAgentName();
      const prepared = startRun({
        root, taskId: id, workflow, config, model: options.model ?? null, thinking: options.thinking,
        instruction: options.instructionFile === undefined ? options.instruction : readFileSync(options.instructionFile, "utf8"),
        stage: options.stage, executors: options.executor, fresh: options.fresh,
        sessionDefaults: { agent: sessionAgent, ...builtinAgents[sessionAgent].sessionDefaults() },
        ...await dispatchCommands(root, id),
        coordinatorCommand: options.step ? undefined : (firstId) => [process.execPath, process.argv[1]!, "run", "coordinate", firstId, "--task", id, "--dir", root],
      });
      if (prepared.run === null) return fail(prepared.problems);
      const label = taskLabel(prepared.title, id);
      prepared.runs.forEach((started) => process.stdout.write(
        `已派发 ${label}：${started.stage.name}（${started.id}）${started.executor ? ` ${started.executor}` : ""}\n` +
        `${started.worktree.path === root ? "项目当前检出" : "Worktree"}: ${started.worktree.path}（${started.worktree.branch}）\n` +
        (started.setupCommands === undefined ? "" : `已运行准备命令：${started.setupCommands} 条\n`) +
        (readResume(join(root, started.dir)) ? `会话记录位置见 knit run status ${id}\n` : `会话记录：${started.dir}/session/\n`),
      ));
      prepared.warnings.forEach((line) => process.stdout.write(`${line}\n`));
    });

  withDirOption(run
    .command("status <id>")
    .description("显示任务上一次或正在跑的执行，以及下一步")
    .option("--json", "输出 JSON"))
    .action((id: string, options: { dir: string; json?: boolean }) => {
      const loaded = loadTask(options.dir, id);
      if (loaded === null) return;
      const workflow = loadWorkflow(loaded.root);
      if (workflow === null) return;
      const status = buildTaskStatus(loaded.root, loaded.stored.dir, workflow, loaded.document, loaded.record);
      if (status instanceof Error) return fail([status.message]);
      const round = currentRound(loaded.root, loaded.record);
      if (options.json) return void process.stdout.write(`${JSON.stringify({ id, title: status.frontmatter.title, workflow: status.workflow.id,
        status: status.status, statusText: status.statusText, stage: status.frontmatter.stage, members: status.members,
        coordinator: round && { pid: round.pid, active: liveCoordinator(round) !== null, stop: round.stop },
        stageChain: roundStages(status, round), next: status.next, nextActions: nextActions(status, cliDispatchMode()),
        dir: shownTaskDirectory(loaded), worktree: status.worktree,
      })}\n`);
      const lines = [...statusLines(status, cliDispatchMode()), ...roundLines(status, round)];
      process.stdout.write(lines.map((line) => `${line}\n`).join(""));
    });

  withDirOption(run
    .command("wait <id>")
    .description("等待本轮连续推进停机或单步执行结束，然后显示结果与下一步"))
    .option("--timeout <秒>", "最多等待的秒数（正整数）")
    .addOption(new Option("--pi-notice", "输出 Pi 唤醒通知正文").hideHelp())
    .action(async (id: string, options: { dir: string; timeout?: string; piNotice?: boolean }) => {
      if (options.timeout !== undefined && !isPositiveInteger(options.timeout)) {
        return fail(["--timeout 需要正整数秒数"]);
      }
      const lines = await waitForRun(options.dir, id, options.timeout === undefined ? undefined : Number(options.timeout), options.piNotice);
      if (lines !== null) process.stdout.write(lines.map((line) => `${line}\n`).join(""));
    });

  withDirOption(run
    .command("cancel <id>")
    .description("停掉任务正在跑的执行，记为失败；后台进程已经不在的也用它记为失败")
    .option("--run <run-id>", "只取消指定执行"))
    .action(async (id: string, options: { dir: string; run?: string }) => {
      const loaded = loadTask(options.dir, id);
      if (loaded === null) return;
      const workflow = loadWorkflow(loaded.root);
      if (workflow === null) return;
      const { root } = loaded;
      const taskId = loaded.document.frontmatter.id;
      const { builtinAgents } = await import("../adapters/agents.js");
      const result = await cancelRun({ root, taskId, workflow, agents: builtinAgents, runId: options.run });
      if (result.cancelled === null) return fail(result.problems);
      const label = taskLabel(loaded.document.frontmatter.title, taskId);
      if (!result.runs.length) process.stdout.write(`已停止 ${label}的连续推进\n`);
      result.runs.forEach((run) => {
        const first = run.alreadyEnded ? `${label}的执行 ${run.runId} 取消前已结束` : run.workerMissing
          ? `${label}的执行 ${run.runId} 进程已经不在了，已记为失败`
          : `已取消 ${label}的执行 ${run.runId}`;
        process.stdout.write(`${first}\n改动文件: ${run.changedPaths.length} 个\n`);
      });
    });

  run.command("coordinate <firstId>", { hidden: true })
    .requiredOption("--task <id>", "任务").requiredOption("--dir <目录>", "项目目录")
    .action(async (firstId: string, options: { task: string; dir: string }) => {
      if (!RUN_ID_PATTERN.test(firstId)) return fail(["无效的执行 ID"]);
      await coordinate(options.dir, options.task, firstId, await dispatchCommands(options.dir, options.task));
    });

  withDirOption(run
    .command("worker <runId>", { hidden: true })
    .requiredOption("--task <id>", "任务")
    .option("--model <模型>", "模型")
    .option("--thinking <等级>", "思考等级"))
    .action(async (runId: string, options: { task: string; model?: string; thinking?: string; dir: string }) => {
      const root = knitRoot(options.dir);
      if (root === null) return;
      const loaded = loadConfig(root);
      if (loaded.config === null) return fail(loaded.problems);
      const workflow = loadWorkflow(root);
      if (workflow === null) return;
      const { builtinAgents } = await import("../adapters/agents.js");
      const block = process.env.REX_BLOCK;
      const problems = await executeRun({
        root,
        taskId: options.task,
        runId,
        workflow,
        model: options.model ?? null,
        thinking: options.thinking,
        agents: builtinAgents,
        paneHost: (loaded.config.run?.mode ?? "auto") === "auto" && block
          ? new (await import("../adapters/rex/pane.js")).RexPaneHost(block)
          : null,
      });
      if (problems.length > 0) fail(problems);
    });
}
