/** Knit 执行接口的 Pi CLI 实现；原生协议、启动参数和权限映射不出适配器。 */
import { RUN_FILES } from "../../contracts/task.js";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentAdapter, AgentLaunch, AgentResult, AgentSession } from "../../contracts/agent.js";
import type { ToolCapability } from "../../contracts/workflow.js";
import { modelFailure } from "../../domain/report.js";
import { inspectNativeSessionFile, piResumeSystemPrompt, verifiedPiResumeId } from "./native-file.js";
import { activityRecorder } from "../../application/run-activity.js";
import { interactivePiCommand, PiAgentRuntime, type PiRuntimeOptions } from "./runtime.js";

const BUILTIN_TOOLS = {
  read: ["read", "grep", "find", "ls"],
  write: ["write", "edit"],
  exec: ["bash"],
} as const;

export function piSessionDefaults() {
  return {
    model: process.env.PI_PROVIDER && process.env.PI_MODEL ? `${process.env.PI_PROVIDER}/${process.env.PI_MODEL}` : null,
    thinking: process.env.PI_REASONING_LEVEL ?? null,
  };
}

export function splitPiModel(model: string) {
  const separator = model.indexOf("/");
  return { provider: model.slice(0, separator), modelId: model.slice(separator + 1) };
}

export class PiExecutionAdapter implements AgentAdapter {
  constructor(private readonly executablePath: string) {}

  checkResume(resumeId: string, cwd: string): string | null {
    const check = inspectNativeSessionFile(resumeId);
    if (!check.exists) return "Pi 原生会话文件不存在";
    if (check.problem) return `Pi 原生会话文件损坏（${check.problem}）`;
    if (!check.hasConversation) return "Pi 原生会话缺少历史交接或助手回复";
    return check.identity?.cwd === cwd || check.identity?.cwd === realpathSync.native(cwd) ? null : "Pi 原生会话的 Worktree 不匹配";
  }

  createSession(input: AgentLaunch): AgentSession {
    return new PiExecutionSession(new PiAgentRuntime({ ...this.options(input), onEvent: piActivity(input.dir, input.attemptId) }), input.resume?.resumeId);
  }

  paneCommand(input: AgentLaunch): readonly string[] {
    return interactivePiCommand({
      ...this.options(input),
      extensionPaths: [fileURLToPath(new URL("./pane-worker.js", import.meta.url))],
    }, {
      KNIT_PANE_DIR: input.dir,
      KNIT_PANE_ATTEMPT: input.attemptId ?? "",
      KNIT_PANE_MODEL: input.model!,
      KNIT_PANE_REPORT: JSON.stringify(input.report),
      KNIT_PANE_RESUME: input.resume ? JSON.stringify(input.resume) : "",
    });
  }

  private options(input: AgentLaunch): PiRuntimeOptions {
    const systemFile = join(input.dir, RUN_FILES.systemFile);
    return {
      executablePath: this.executablePath,
      ...splitPiModel(input.model!),
      appendSystemPrompt: input.resume ? piResumeSystemPrompt(input.resume.resumeId, systemFile) : systemFile,
      thinkingLevel: input.thinking ?? undefined,
      cwd: input.cwd,
      sessionFile: input.resume?.resumeId,
      sessionDir: join(input.dir, "session"),
      ...runtimeTools(input.capabilities),
    };
  }
}

class PiExecutionSession implements AgentSession {
  constructor(private readonly runtime: PiAgentRuntime, private readonly requestedFile?: string) {}

  get resumeId() { return verifiedPiResumeId(this.runtime.sessionFile, this.runtime.nativeSessionId); }

  get sessionFile() { return this.runtime.sessionFile; }

  async start() {
    const started = await this.runtime.start();
    if (!started.ok) {
      const recoverable = started.failure === "connection_closed" || started.failure === "session_identity_mismatch" || started.failure === "no_session_state";
      return this.requestedFile && recoverable ? { resumeFailure: started.detail } : started.detail;
    }
    return this.requestedFile && this.resumeId !== this.requestedFile ? { resumeFailure: "Pi 启动时未打开指定的原生会话" } : null;
  }

  async prompt(message: string): Promise<AgentResult> {
    const settled = await this.runtime.prompt(message);
    if (!settled.settled) return { report: null, failure: settled.diagnostics ? `执行者中途退出：${settled.diagnostics}` : "执行者中途退出" };
    if (settled.aborted) return { report: null, failure: "执行者被中止" };
    const error = this.runtime.lastModelError();
    if (error !== null) return { report: null, failure: modelFailure(error).failure! };
    return { report: await this.runtime.getLastAssistantText(), failure: null };
  }

  async stop(): Promise<void> { await this.runtime.dispose(); }
}

export const activityEvents = ["message_start", "message_update", "message_end", "tool_execution_start", "tool_execution_end"] as const;

export function piActivity(dir: string, attempt?: string) {
  const activity = activityRecorder(dir, attempt);
  return (event: { type: string; message?: unknown }) => {
    if (event.type === "tool_execution_start") activity.progress("tool");
    if (event.type === "tool_execution_end") activity.progress("result");
    if (event.type !== "message_start" && event.type !== "message_update" && event.type !== "message_end") return;
    const message = event.message as { role?: string; stopReason?: string } | undefined;
    if (message?.role === "user" && event.type === "message_start") activity.progress("input");
    if (message?.role === "assistant" && message.stopReason !== "error" && message.stopReason !== "aborted" && event.type !== "message_start") activity.progress("model");
  };
}

function runtimeTools(capabilities: readonly ToolCapability[] | null): Pick<PiRuntimeOptions, "capabilities" | "tools" | "toolAdditions" | "excludeTools"> {
  if (capabilities === null) return { capabilities: null, tools: null };
  const wanted = Object.entries(BUILTIN_TOOLS).flatMap(([capability, names]) =>
    capabilities.includes(capability as ToolCapability) ? [...names] : [],
  );
  if (!capabilities.includes("external")) return { capabilities, tools: wanted };
  // external 保留扩展工具，只排除没有授权的内置工具。
  return {
    capabilities,
    tools: null,
    toolAdditions: wanted,
    excludeTools: Object.values(BUILTIN_TOOLS).flat().filter((name) => !wanted.includes(name)),
  };
}
