import { type ChildProcess, spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TASK_PRIORITIES, TASK_VERIFICATIONS } from "../../contracts/task.js";
import { THINKING_LEVELS } from "../../contracts/workflow.js";
import type { Context, Pi } from "./bridge-context.js";
import type { RunMonitor } from "./bridge-monitor.js";

export interface ToolResult {
  content: { type: "text"; text: string }[];
  details: undefined;
  isError?: true;
}

export const waitingHint = "已派发的实现、验证等工作由执行者在后台完成。主会话只继续派发本批已确定的其余独立任务，派完立即结束当前轮，等待自动通知。等待期间不要轮询 wait 或 status。收到完成通知或用户新消息后再继续。";

export interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

interface TaskParams {
  action: "new" | "use" | "ready" | "close" | "show" | "cancel" | "list";
  taskId?: string;
  title?: string;
  slug?: string;
  workflow?: string;
  verification?: string;
  priority?: string;
  parent?: string;
  dependsOn?: string[];
  result?: string;
  paths?: string[];
  reason?: string;
  archive?: boolean;
  limit?: number;
  grep?: string;
}

interface RunParams {
  action: "start" | "status" | "cancel";
  taskId: string;
  model?: string;
  thinking?: string;
  instruction?: string;
  stage?: string;
  executors?: string[];
  step?: boolean;
  fresh?: boolean;
  runId?: string;
}

interface DeliverParams {
  taskId: string;
  preview?: boolean;
  authorization?: string;
  message?: string;
}

const SELECTION = "knit.selection";

export function registerTools(pi: Pi, root: string, trackRun: RunMonitor["trackRun"]) {
  pi.registerTool<TaskParams>({
    name: "knit_task",
    label: "Knit task",
    description:
      "管理 Knit 任务。new 建一份草稿（要有 title），建议同时提供简短英文 kebab-case 的 slug（如 fix-login-timeout）用于目录和任务分支名，返回任务标题、编号、task.md 的路径、draft 状态和当前会话是否选中了它；new 不改变当前的任务选择，创建失败时返回原因，选择不变。use 选中一个任务（之后每一轮都能看到它的状态、下一步及补充的环节规范；不带 taskId 是取消选中），ready 确认需求，close 把任务记为完成并写下结果（要有 result），对 done 任务仅传 paths 可补录改动文件，show 按 taskId 查看任务详情，cancel 按 taskId 取消并归档任务（要有非空 reason），list 列出任务（默认只列当前未归档的活跃任务；仅在需要回溯历史任务时传 archive 为 true 改列已归档任务，可配 grep 匹配 ID 或标题、limit 限制条数）。task.md 的正文用普通的读写工具直接改。",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["new", "use", "ready", "close", "show", "cancel", "list"] },
        taskId: { type: "string" },
        title: { type: "string" },
        slug: { type: "string", description: "用于任务目录名和任务分支的简短英文短名（kebab-case，如 fix-login-timeout）" },
        workflow: { type: "string" },
        verification: { type: "string", enum: [...TASK_VERIFICATIONS] },
        priority: { type: "string", enum: [...TASK_PRIORITIES] },
        parent: { type: "string" },
        dependsOn: { type: "array", items: { type: "string" } },
        result: { type: "string" },
        paths: { type: "array", items: { type: "string" } },
        reason: { type: "string" },
        archive: { type: "boolean", description: "仅在需要回溯历史任务时设为 true，改列已归档任务；默认只列当前活跃任务" },
        limit: { type: "integer", minimum: 1 },
        grep: { type: "string" },
      },
      required: ["action"],
    },
    execute: (_toolCallId, params, _signal, _onUpdate, ctx) => task(root, pi, params, ctx),
  });

  pi.registerTool<RunParams>({
    name: "knit_run",
    label: "Knit run",
    description:
      `派发和查看执行者。start 从下一个环节开始连续推进，首轮准备完成后返回，step 为 true 时只执行一个环节。${waitingHint}并行审查全部结束后，按通知里的报告和结论裁决，用 instruction 把修改清单交给下一次 start，可用 stage 指定裁决目标环节；若无 changes_requested 且工作区未变更，可用 executors 仅补跑未通过成员；fresh 为 true 时强制新会话；status 看上一次或正在跑的执行和下一步；cancel 停掉正在跑的执行并记为失败，可用 runId 指定单个执行。`,
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["start", "status", "cancel"] },
        taskId: { type: "string" },
        runId: { type: "string", description: "cancel 时指定要停止的执行" },
        model: { type: "string" },
        instruction: { type: "string", description: "start 时交给执行者的裁决或修改清单" },
        stage: { type: "string", description: "并行审查裁决时指定 start 的目标环节" },
        executors: { type: "array", items: { type: "string" }, description: "并行审查待裁决且工作区未变更时，仅补跑指定的未通过成员" },
        step: { type: "boolean", description: "start 时只执行下一个环节" },
        fresh: { type: "boolean", description: "start 时强制用完整交接新开会话" },
        thinking: { type: "string", enum: [...THINKING_LEVELS] },
      },
      required: ["action", "taskId"],
    },
    execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
      const finish = params.action === "cancel" && params.runId !== undefined ? undefined : trackRun(params.action, params.taskId);
      const result = await run(root, params, ctx);
      finish?.(!result.isError, result.content[0]!.text.split("\n"), ctx);
      if (!result.isError && params.action === "start") result.content[0]!.text += `\n${waitingHint}`;
      return result;
    },
  });

  pi.registerTool<DeliverParams>({
    name: "knit_deliver",
    label: "Knit deliver",
    description:
      "交付一个完成的任务：归档；项目在 Git 仓库里时再提交一次，不推送。首次派发在项目当前检出的任务直接在当前分支交付。使用独立 Worktree 的任务在任务分支上交付；这类任务的项目配置 worktree.autoMerge 为 true 时，交付成功后自动合并进主检出的当前分支并清理 Worktree 和任务分支，否则由主会话按 knit deliver 输出给出的命令合并和清理。一次交付的授权同时覆盖合并和清理。自动合并或清理失败仍返回交付成功，须看输出；合并失败时由主会话把 Git 错误给用户看并问他怎么处理，不自己解决冲突或强行合并。preview 为真时只列出会做什么。实际交付前须取得用户明确授权。authorization 记录用户同意交付的依据或原话，例如用户在选项卡片中确认交付。message 是提交文案，在 Git 仓库里交付时要有。",
    parameters: {
      type: "object",
      properties: {
        taskId: { type: "string" },
        preview: { type: "boolean" },
        authorization: { type: "string" },
        message: { type: "string" },
      },
      required: ["taskId"],
    },
    execute: (_toolCallId, params) => deliver(root, params),
  });
}

async function task(root: string, pi: Pi, params: TaskParams, ctx: Context): Promise<ToolResult> {
  const missing = (name: string) => failure(`knit_task 的 ${params.action} 要有 ${name}`);
  if (params.action === "list") return toResult(await runKnit(root, ["task", "list", ...(params.archive ? ["--archive"] : []),
    ...optArg("--limit", params.limit, true),
    ...optArg("--grep", params.grep, true),
  ]));
  if (params.action === "new") {
    if (!params.title) return missing("title");
    return toResult(
      await runKnit(root, [
        "task",
        "new",
        `--title=${params.title}`,
        ...optArg("--slug", params.slug),
        ...optArg("--workflow", params.workflow),
        ...optArg("--verification", params.verification),
        ...optArg("--priority", params.priority),
        ...optArg("--parent", params.parent),
        ...(params.dependsOn ?? []).map((id) => `--depends-on=${id}`),
      ], { ...process.env, KNIT_HOST: "pi", KNIT_HOST_SESSION: ctx.sessionManager.getSessionId() }),
    );
  }
  if (params.action === "use") return use(root, pi, params.taskId);
  if (!params.taskId) return missing("taskId");
  if (params.action === "show" || params.action === "ready") return toResult(await runKnit(root, ["task", params.action, params.taskId]));
  if (params.action === "cancel") {
    if (!params.reason?.trim()) return missing("reason");
    return toResult(await runKnit(root, ["task", "cancel", params.taskId, `--reason=${params.reason}`]));
  }
  if (params.result === undefined && !params.paths?.length) return missing("result 或 paths");
  return toResult(
    await runKnit(root, [
      "task",
      "close",
      params.taskId,
      ...optArg("--result", params.result, true),
      ...(params.paths ?? []).map((path) => `--paths=${path}`),
      // 补录时 CLI 需要区分没有传 reason 和显式传入空字符串。
      ...optArg("--reason", params.reason, params.result === undefined),
    ]),
  );
}

async function run(root: string, params: RunParams, ctx: Context): Promise<ToolResult> {
  if (!params.taskId) return failure(`knit_run 的 ${params.action} 要有 taskId`);
  if (params.action === "start" && params.executors !== undefined && params.executors.length === 0) {
    return failure("knit_run 的 executors 不能为空");
  }
  const result = await runKnit(root,
    [
      "run", params.action, params.taskId,
      ...optArg("--run", params.action === "cancel" ? params.runId : undefined, true),
      ...(params.action === "start" ? [
        ...optArg("--model", params.model),
        ...optArg("--thinking", params.thinking),
        ...optArg("--stage", params.stage),
        ...(params.executors?.length ? ["--executor", ...params.executors] : []),
        ...optArg("--instruction", params.instruction, true),
        ...(params.step ? ["--step"] : []),
        ...(params.fresh ? ["--fresh"] : []),
      ] : []),
    ],
    params.action === "start"
      ? { ...process.env, KNIT_SESSION_AGENT: "pi", PI_PROVIDER: ctx.model?.provider, PI_MODEL: ctx.model?.id, PI_REASONING_LEVEL: ctx.thinkingLevel }
      : process.env,
  );
  return toResult(result);
}

async function deliver(root: string, params: DeliverParams): Promise<ToolResult> {
  if (!params.taskId) return failure("knit_deliver 要有 taskId");
  if (params.preview === true) return withMessageFile(root, ["deliver", params.taskId, "--preview"], params.message);
  if (!params.authorization?.trim()) return failure("交付需要用户明确授权，请用 authorization 记录用户同意交付的依据或原话");
  return withMessageFile(root, ["deliver", params.taskId, `--authorization=${params.authorization}`], params.message);
}

/** 运行 knit；给了提交文案时写进一个临时文件，用 --message-file 交给命令，做完删掉。 */
async function withMessageFile(root: string, args: string[], message: string | undefined): Promise<ToolResult> {
  if (!message?.trim()) return toResult(await runKnit(root, args));
  // 提交文案的文件不能放在项目里：放在项目里它自己就成了工作区的一处改动。
  const dir = await mkdtemp(join(tmpdir(), "knit-message-"));
  try {
    const path = join(dir, "message.txt");
    await writeFile(path, message);
    return toResult(await runKnit(root, [...args, `--message-file=${path}`]));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** 选中的任务只决定每轮显示哪个任务；写在会话记录里，会话重开之后还在。不带 `taskId` 是取消选中。 */
async function use(root: string, pi: Pi, taskId: string | undefined): Promise<ToolResult> {
  if (!taskId) {
    pi.appendEntry(SELECTION, { taskId: null });
    return { content: [{ type: "text", text: "已取消选中" }], details: undefined };
  }
  const shown = await runKnit(root, ["task", "show", taskId]);
  if (shown.code !== 0) return toResult(shown);
  pi.appendEntry(SELECTION, { taskId });
  const title = /^标题: (.+)$/m.exec(shown.stdout)?.[1];
  const label = title ? `${title}（${taskId}）` : taskId;
  return { content: [{ type: "text", text: `已选中 ${label}\n${shown.stdout.trimEnd()}` }], details: undefined };
}

/** 最后一条选择记录里的任务；没有选过或者取消了是 null。 */
export function selectedTask(ctx: Context): string | null {
  const last = ctx.sessionManager.getBranch().findLast((entry) => entry.type === "custom" && entry.customType === SELECTION);
  return (last?.data as { taskId: string | null } | undefined)?.taskId ?? null;
}

/** 写成 `--选项=值` 的一个参数：值以 `-` 开头时不会被当成别的选项。没有给就不出现。 */
function optArg(option: string, value: string | number | undefined, keepEmpty = false): string[] {
  return value === undefined || (value === "" && !keepEmpty) ? [] : [`${option}=${value}`];
}

/** 运行 PATH 上的 knit，不设超时。启动不了时不抛错，当作退出码 1。 */
export function runKnit(root: string, args: string[], env = process.env): Promise<CommandResult> {
  return startKnit(root, args, env).result;
}

/** 启动 knit 并返回子进程，调用方可以不等它或者中途杀掉它。 */
export function startKnit(root: string, args: string[], env = process.env, input?: string): { child: ChildProcess; result: Promise<CommandResult> } {
  const child = spawn("knit", input === undefined ? [...args, "--dir", root] : args, { cwd: root, env, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] });
  if (input !== undefined) {
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  }
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  child.stdout!.on("data", (chunk: Buffer) => stdout.push(chunk));
  child.stderr!.on("data", (chunk: Buffer) => stderr.push(chunk));
  const result = new Promise<CommandResult>((resolve) => {
    // 启动不了时 error 在 close 之前发出，后一次 resolve 不起作用。
    child.on("error", (error) =>
      resolve({ code: 1, stdout: "", stderr: `运行不了 knit 命令（${error.message}）；确认 knit 已经安装并且在 PATH 上` }),
    );
    child.on("close", (code) =>
      resolve({ code: code ?? 1, stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8") }),
    );
  });
  return { child, result };
}

/** 工具的结果就是命令的输出：成功是标准输出，失败是标准错误（空的就用标准输出）。 */
function toResult(result: CommandResult): ToolResult {
  if (result.code === 0) return { content: [{ type: "text", text: result.stdout.trimEnd() }], details: undefined };
  return failure(result.stderr.trimEnd() || result.stdout.trimEnd());
}

function failure(text: string): ToolResult {
  return { content: [{ type: "text", text }], details: undefined, isError: true };
}
