import { existsSync } from "node:fs";
import { join } from "node:path";
import { Option, type Command } from "commander";
import { readWorkflow } from "../application/project-config.js";
import { startingWorker } from "../application/run-control.js";
import { draftNextAction, shownStatus } from "../application/session-context.js";
import { archivedTaskHeaders, createTask, findArchivedTasks, scanTasks, shownTaskDirectory, taskCommit } from "../application/task-store.js";
import { taskBranch, taskCheckout } from "../application/worktree.js";
import type { RequirementProblems } from "../application/task-lifecycle.js";
import { RUNS_DIR, TASK_PRIORITIES, TASK_VERIFICATIONS, type TaskFrontmatter, type TaskRecord } from "../contracts/task.js";
import { nextStep } from "../domain/progress.js";
import { selectWorkflow, type WorkflowDefinition } from "../domain/workflow.js";
import { gitSync, processIdentities, readProcessRegistration, registeredPid, shellQuote } from "../infrastructure/process.js";
import { clarifyStateOf, SCENARIO_FORMAT_EXAMPLE, scenarioStateOf } from "../domain/task-requirements.js";
import { cleanupLines, fail, knitRoot, loadTask, parentClosureHint, taskLabel } from "./shared.js";

function requirementLines(problems: RequirementProblems): string[] {
  return [
    ...(problems.blocking > 0
      ? [
          `「待澄清」里还有 ${problems.blocking} 项 [blocking]：`,
          ...problems.blockingItems.map((item) => `  - ${item}`),
          "  和用户定下来之后，把结论写进正文并删掉这一行。",
        ]
      : []),
    ...(problems.scenarioIssues.length > 0
      ? [`「完成条件」的场景有 ${problems.scenarioIssues.length} 处写法问题：`, ...problems.scenarioIssues.map((issue) => `  - ${issue}`)]
      : []),
    ...(problems.missingScenarios ? ["独立审查的任务必须把完成条件写成场景；另一条路是把 task.md 开头的 verification 改成 self。"] : []),
    ...(problems.scenarioIssues.length > 0 || problems.missingScenarios ? ["场景的写法：", SCENARIO_FORMAT_EXAMPLE] : []),
  ];
}

interface TaskListItem extends Omit<TaskFrontmatter, "workflow"> {
  workflow: string | null;
  dir: string;
  statusText: string;
  depth: number;
  blockedBy: readonly string[];
  readiness: ReturnType<typeof shownStatus>["draft"];
  running: { id: string; executor: string | null; state: string; startedAt: string }[];
  labels: string[];
}

type TaskRow = { frontmatter: TaskFrontmatter; record: TaskRecord; dir: string; display: ReturnType<typeof shownStatus> };

function taskList(root: string, archive: boolean, grep?: string, limit?: number) {
  const keyword = grep?.toLowerCase();
  const matches = (fields: TaskFrontmatter) => keyword === undefined || fields.id.toLowerCase().includes(keyword) || fields.title.toLowerCase().includes(keyword);
  const result = { archive, limit: limit ?? null };
  if (archive) {
    const { headers, broken } = archivedTaskHeaders(root);
    const fields = headers.filter(matches).sort((a, b) =>
      Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.id.localeCompare(b.id));
    return { ...result, broken, unmergedBranches: [], total: fields.length, tasks: fields.slice(0, limit).map((task): TaskListItem => ({
      ...task, workflow: task.workflow ?? null, statusText: task.status === "active" ? `active(${task.stage})` : task.status,
      depth: 0, blockedBy: [], readiness: null, running: [], labels: [],
    })) };
  }
  const broken: { dir: string; problems: readonly string[] }[] = [];
  const items: TaskListItem[] = [];
  const tasks = scanTasks(root, "active");
  const rows = tasks.flatMap((task) => {
    if (task.document === null || task.record === null) {
      broken.push({ dir: task.dir, problems: task.problems });
      return [];
    }
    const frontmatter = task.document.frontmatter;
    if (!matches(frontmatter)) return [];
    return [{ frontmatter, record: task.record, dir: task.dir, display: shownStatus(task.document, task.record) }];
  });
  rows.sort((a, b) => a.frontmatter.priority.localeCompare(b.frontmatter.priority) ||
    Date.parse(a.frontmatter.createdAt) - Date.parse(b.frontmatter.createdAt));
  const registrations = rows.flatMap((row) => row.record.runs.filter((run) => run.endedAt === null).map((run) => ({
    id: run.id, worker: readProcessRegistration(join(root, RUNS_DIR, run.id, "worker.json")),
  })));
  const identities = processIdentities(registrations.flatMap(({ worker }) => worker === null ? [] : [worker.pid]));
  const liveRuns = new Set(registrations.filter(({ worker }) => registeredPid(worker, identities) !== null).map((run) => run.id));

  const unmerged = new Set(gitSync(["for-each-ref", "--no-merged=HEAD", "--format=%(refname:lstrip=2)", "refs/heads/knit/"], root)
    .stdout.split("\n").filter(Boolean));
  const activeIds = new Set(tasks.map((task) => task.id));
  const dependencies = rows.flatMap((row) => row.frontmatter.dependsOn).filter((id) => !activeIds.has(id));
  const satisfied = new Set([...findArchivedTasks(root, dependencies)]
    .filter((task) => task.document?.frontmatter.status === "delivered" && (task.record?.worktreeEnabled === false || !unmerged.has(taskBranch(task.dir))))
    .map((task) => task.id));

  const workflow = readWorkflow(root).workflow;
  const ids = new Set(rows.map((row) => row.frontmatter.id));
  const children = Map.groupBy(rows, (row) => ids.has(row.frontmatter.parent ?? "") ? row.frontmatter.parent : null);
  const visited = new Set<TaskRow>();
  function visit(row: TaskRow, depth: number): void {
    if (visited.has(row) || (limit !== undefined && items.length >= limit)) return;
    visited.add(row);
    const parent = row.frontmatter.parent;
    const blockedBy = row.frontmatter.dependsOn.filter((id) => !satisfied.has(id));
    const running = row.record.runs.filter((run) => run.endedAt === null).map((run) => ({
      id: run.id, executor: run.executor ?? null, startedAt: run.startedAt,
      state: startingWorker(root, row.frontmatter.id, run) ? "starting" : liveRuns.has(run.id) ? "running" : "exited",
    }));
    items.push({ ...row.frontmatter, workflow: row.frontmatter.workflow ?? workflow?.defaultWorkflow ?? null,
      dir: row.dir, status: row.display.status, statusText: row.display.text, readiness: row.display.draft, blockedBy, depth, running,
      labels: [...(parent !== null && !ids.has(parent) ? [`父:${parent}`] : []),
        ...(blockedBy.length ? [`阻塞:${blockedBy.join(", ")}`] : []), ...runLabels(row, workflow, running)],
    });
    children.get(row.frontmatter.id)?.forEach((child) => visit(child, depth + 1));
  }
  children.get(null)?.forEach((row) => visit(row, 0));
  // 手写 parent 形成环时，这组任务也要可见。
  rows.forEach((row) => visit(row, 0));
  const activeBranches = new Set(tasks.filter((task) => task.record?.worktreeEnabled !== false).map((task) => taskBranch(task.dir)));
  return { ...result, tasks: items, broken, total: rows.length, unmergedBranches: [...unmerged].filter((branch) => !activeBranches.has(branch)) };
}

function taskListLines(list: ReturnType<typeof taskList>, filtered: boolean) {
  const lines = list.tasks.map((task) => "  ".repeat(task.depth) +
    [task.priority, task.id, task.statusText, task.title, ...task.labels].join("  "));
  if (list.limit !== null && list.total > list.limit) lines.push(`仅显示前 ${list.limit} 条，共 ${list.total} 条`);
  if (list.total === 0 && (filtered || list.archive || !list.broken.length)) lines.push(filtered ? "没有匹配的任务" : "没有任务");
  if (list.unmergedBranches.length) lines.push("", "尚未合并进 HEAD 的任务分支，可在当前检出运行：",
    ...list.unmergedBranches.map((branch) => `  git merge --no-edit ${shellQuote(branch)}`));
  if (list.archive) return lines;
  lines.push(...list.broken.slice(0, 5).map((task) => `${task.dir}：${task.problems[0]}`));
  if (list.broken.length > 5) lines.push(`另有 ${list.broken.length - 5} 个损坏目录未列出`);
  return lines;
}

function runLabels(row: TaskRow, workflow: WorkflowDefinition | null, runs: TaskListItem["running"]): string[] {
  if (!runs.length) {
    const status = row.frontmatter.status;
    if (workflow === null || row.display.stale || (status !== "ready" && status !== "active")) return [];
    const route = selectWorkflow(workflow, row.frontmatter.workflow);
    if (route instanceof Error) return [route.message];
    return nextStep(route, row.frontmatter.verification, row.record).kind === "arbitrate" ? ["待裁决"] : [];
  }
  return runs.map((run) => {
    const member = runs.length > 1 ? `${run.executor ?? run.id}:` : "";
    if (run.state === "starting") return `${member}正在启动`;
    if (run.state === "exited") return `${member}进程已退出`;
    const minutes = Math.floor((Date.now() - Date.parse(run.startedAt)) / 60000);
    return `${member}运行中 ${minutes >= 1 ? `${minutes}m` : "<1m"}`;
  });
}

export function registerTaskCommands(program: Command): void {
  const task = program.command("task").description("创建、查看和结束任务");

  task
    .command("new")
    .description("创建一个任务")
    .requiredOption("--title <标题>", "任务标题")
    .option("--slug <名称>", "目录名里的名称", "task")
    .option("--workflow <名称>", "任务使用的工种")
    .addOption(new Option("--verification <方式>", "验证方式").choices(TASK_VERIFICATIONS).default("self"))
    .addOption(new Option("--priority <优先级>", "优先级").choices(TASK_PRIORITIES).default("P2"))
    .option("--parent <id>", "上级任务")
    .option("--depends-on <id...>", "要先完成的任务", [])
    .option("--dir <目录>", "项目目录", process.cwd())
    .action(
      (options: {
        title: string;
        slug: string;
        workflow?: string;
        verification: TaskFrontmatter["verification"];
        priority: TaskFrontmatter["priority"];
        parent?: string;
        dependsOn: string[];
        dir: string;
      }) => {
        const root = knitRoot(options.dir);
        if (root === null) return;
        if (options.title.trim() === "") return fail(["--title 不能为空"]);
        const result = createTask(root, {
          title: options.title.trim(),
          slug: options.slug,
          workflow: options.workflow,
          verification: options.verification,
          priority: options.priority,
          parent: options.parent ?? null,
          dependsOn: options.dependsOn,
        });
        if (result.created === null) return fail(result.problems);
        const label = taskLabel(result.created.title, result.created.id);
        process.stdout.write(`已创建 ${label}\n${result.created.file}\n`);
        if (process.env.KNIT_HOST && process.env.KNIT_HOST_SESSION) {
          process.stdout.write(`${label} · draft · 当前会话未选中新草稿\n[task.md](${result.created.file})\n`);
        }
      },
    );

  task
    .command("list")
    .description("列出任务")
    .option("--archive", "改列已归档的任务", false)
    .option("--limit <数量>", "最多显示的匹配任务数（正整数）")
    .option("--grep <关键词>", "按 ID 或标题筛选任务，忽略大小写")
    .option("--json", "输出 JSON")
    .option("--dir <目录>", "项目目录", process.cwd())
    .action((options: { archive: boolean; dir: string; limit?: string; grep?: string; json?: boolean }) => {
      if (options.limit !== undefined && (!/^[1-9]\d*$/.test(options.limit) || !Number.isSafeInteger(Number(options.limit)))) {
        return fail(["--limit 需要正整数"]);
      }
      const root = knitRoot(options.dir);
      if (root === null) return;
      const list = taskList(root, options.archive, options.grep, options.limit === undefined ? undefined : Number(options.limit));
      process.stdout.write((options.json ? JSON.stringify(list) : taskListLines(list, options.grep !== undefined).join("\n")) + "\n");
    });

  task
    .command("show <id>")
    .description("显示一个任务的情况")
    .option("--json", "输出 JSON")
    .option("--dir <目录>", "项目目录", process.cwd())
    .action(async (id: string, options: { dir: string; json?: boolean }) => {
      const loaded = loadTask(options.dir, id);
      if (loaded === null) return;
      const frontmatter = loaded.document.frontmatter;
      const definition = readWorkflow(loaded.root).workflow;
      const workflowId = frontmatter.workflow ?? definition?.defaultWorkflow ?? "feature";
      const name = definition?.workflows[workflowId]?.name;
      const status = shownStatus(loaded.document, loaded.record);
      const scenarios = status.draft?.scenarios ?? scenarioStateOf(loaded.document.requirement);
      const clarify = status.draft?.clarify ?? clarifyStateOf(loaded.document.requirement);
      const { recordedPaths } = await import("../domain/task.js");
      const changed = recordedPaths(loaded.record);
      const worktree = taskCheckout(loaded.root, loaded.stored.dir, loaded.record.worktreeEnabled);
      const commit = taskCommit(loaded);
      if (options.json) return void process.stdout.write(`${JSON.stringify({ ...frontmatter, status: status.status,
        statusText: status.text, nextAction: status.draft && draftNextAction(status.draft, id), workflow: workflowId,
        dir: shownTaskDirectory(loaded), worktree: loaded.record.worktreeEnabled === false || existsSync(join(worktree.path, ".git")) ? worktree : null,
        commit, clarifications: clarify, scenarios, changedPaths: changed, runs: loaded.record.runs,
      })}\n`);
      const lines = [
        `标题: ${frontmatter.title}`,
        `ID: ${frontmatter.id}`,
        `状态: ${status.text}`,
        ...(status.draft === null ? [] : [`下一步: ${draftNextAction(status.draft, id)}`]),
        `工种: ${workflowId}${name ? `（${name}）` : ""}`,
        `验证: ${frontmatter.verification}`,
        `优先级: ${frontmatter.priority}`,
        `父任务: ${frontmatter.parent ?? "无"}`,
        `依赖: ${frontmatter.dependsOn.join(", ") || "无"}`,
        `目录: ${shownTaskDirectory(loaded)}`,
        ...(loaded.record.worktreeEnabled === false ? [`项目当前检出: ${worktree.path}（${worktree.branch}）`] : existsSync(join(worktree.path, ".git")) ? [`Worktree: ${worktree.path}（${worktree.branch}）`] : []),
        ...(commit === null ? [] : [`提交: ${commit}`]),
        `完成条件: ${scenarios.scenarios.length} 个场景` +
          (scenarios.issues.length > 0 ? `，${scenarios.issues.length} 处写法问题` : ""),
        `待澄清: ${clarify.blocking} 项 blocking，${clarify.assumed} 项 assumed`,
        ...clarify.blockingItems.map((item) => `  - ${item}`),
        ...(loaded.record.runs.length ? [`执行历史（${loaded.record.runs.length} 次）:`, ...loaded.record.runs.map((run) => {
          const result = run.endedAt === null ? "进行中" : run.failure !== null ? `失败: ${run.failure}`
            : run.verdict !== null ? `结论: ${run.verdict}` : "正常结束";
          return `  ${run.id}  ${run.stage}${run.batchId && run.executor ? `/${run.executor}` : ""}  Agent: ${run.agent}  ${result.replace(/\s*[\r\n]+\s*/g, " ")}`;
        })] : []),
        ...(changed.length > 0 ? [`改动文件（${changed.length}）:`, ...changed.map((path) => `  ${path}`)] : []),
      ];
      process.stdout.write(lines.map((line) => `${line}\n`).join(""));
    });

  task
    .command("ready <id>")
    .description("确认一个任务的需求")
    .option("--dir <目录>", "项目目录", process.cwd())
    .action(async (id: string, options: { dir: string }) => {
      const root = knitRoot(options.dir);
      if (root === null) return;
      const { readyTask } = await import("../application/task-lifecycle.js");
      const result = readyTask(root, id);
      if (result.kind === "refused") return fail(result.problems);
      if (result.kind === "invalidRequirement") return fail(requirementLines(result));
      const label = taskLabel(result.title, id);
      if (result.kind === "alreadyReady") return void process.stdout.write(`已确认 ${label}，需求没有变化\n`);
      process.stdout.write(
        `已确认 ${label}：${result.scenarios} 个场景\n` +
          (result.assumed > 0 ? `还有 ${result.assumed} 项 [assumed] 没有得到用户确认\n` : ""),
      );
    });

  task
    .command("close <id>")
    .description("完成任务并写下结果，或给 done 任务补录改动文件")
    .option("--result <总结>", "完成 ready 或 active 任务时必填：做成了什么、完成条件是否都满足、怎么验证的")
    // 占位名用拉丁字母：commander 靠 `\w...>` 认出“可以给多个”，中文占位名认不出来。
    .option("--paths <path...>", "主会话自己改动的文件", [])
    .option("--reason <理由>", "独立审查的任务没有审查通过的记录时，直接完成的理由")
    .option("--dir <目录>", "项目目录", process.cwd())
    .action(async (id: string, options: { result?: string; paths: string[]; reason?: string; dir: string }) => {
      const root = knitRoot(options.dir);
      if (root === null) return;
      const { closeTask } = await import("../application/task-lifecycle.js");
      const result = closeTask(root, id, options);
      if (result.kind === "refused") return fail(result.problems);
      const label = taskLabel(result.title, id);
      process.stdout.write(result.kind === "pathsRegistered" ? `已补录 ${label}的改动路径：${result.paths.join("、")}\n` : `已完成 ${label}\n`);
    });

  task
    .command("cancel <id>")
    .description("取消一个任务并归档")
    .option("--reason <原因>", "为什么不做了")
    .option("--preview", "预览取消与清理范围")
    .option("--json", "输出预览 JSON")
    .option("--dir <目录>", "项目目录", process.cwd())
    .action(async (id: string, options: { reason?: string; dir: string; preview?: boolean; json?: boolean }) => {
      if (options.json && !options.preview) return fail(["--json 需要与 --preview 一起使用"]);
      if (!options.preview && options.reason === undefined) return fail(["error: required option '--reason <原因>' not specified"]);
      const root = knitRoot(options.dir);
      if (root === null) return;
      const { cancelTask, previewCancelTask } = await import("../application/task-lifecycle.js");
      if (options.preview) {
        const preview = previewCancelTask(root, id, options.reason);
        if (preview.kind === "refused") return fail(preview.problems);
        if (options.json) return void process.stdout.write(`${JSON.stringify(preview)}\n`);
        const discarded = preview.discarded;
        const lines = [`取消预览：${taskLabel(preview.title, id)}`, `目标归档路径：${preview.archiveDir}`,
          ...(preview.projectCheckout ? [`保留当前检出 ${preview.projectCheckout.path}（${preview.projectCheckout.branch}）及未提交改动`] : []),
          preview.removeWorktree ? `将强制删除 Worktree：${preview.worktree?.path}` : "没有要删除的独立 Worktree",
          preview.deleteBranch ? `将强制删除分支：${preview.worktree?.branch}` : "没有要删除的任务分支",
          `将永久丢弃 ${discarded.total} 个文件的未提交改动（暂存 ${discarded.staged}，未暂存 ${discarded.unstaged}，删除 ${discarded.deleted}，未跟踪 ${discarded.untracked}）`,
          ...(discarded.total > discarded.paths.length ? [`仅列前 ${discarded.paths.length} 个路径，共 ${discarded.total} 个`] : []),
          ...discarded.paths.map((path) => `  ${JSON.stringify(path)}`),
        ];
        return void process.stdout.write(`${lines.join("\n")}\n`);
      }
      const result = cancelTask(root, id, { reason: options.reason! });
      if (result.kind === "refused") return fail(result.problems);
      const lines = [`已取消 ${taskLabel(result.title, id)}`, result.archiveDir, ...cleanupLines(root, result.cleanup), ...parentClosureHint(result.parent)];
      process.stdout.write(`${lines.join("\n")}\n`);
    });
}
