import { RUN_FILES } from "../../contracts/task.js";
import { rexSubmission } from "../rex-submit.js";
import { AgyActivity, startupLog } from "./activity.js";
import { logWorkerError, SESSION_FILE_LOCATOR } from "../../application/run-files.js";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { constants, copyFileSync, createWriteStream, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface, type Interface } from "node:readline";
import { finished } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import type { AgentAdapter, AgentLaunch, AgentResult, AgentSession } from "../../contracts/agent.js";
import { runPaneSession } from "../../application/run-execute.js";
import { closeUsage, openUsageRange, rememberUsageStart } from "../../application/run-usage.js";
import { executorEnv, signalProcessGroup, withFileLock } from "../../infrastructure/process.js";
import { atomicWrite } from "../../infrastructure/fs.js";
import { resolveWithMissingTail } from "../../infrastructure/paths.js";
import { AgyBroker } from "./broker.js";
import { errorText } from "../../contracts/primitives.js";
import { AGY_HOME_DIR, AGY_SETTINGS, agyExecutable, COMMAND_TEMP_PREFIX, commandScope, handoffReadPaths, HOOKS, permits, SANDBOX, sandboxProfile, stopCommandProcesses } from "./isolation.js";
import { type AgyObject, hasProtocolMarker, protocolErrorText, object, permissionError, resultOf, SUBMIT, transcriptRows, transcriptTurn, TURN_INSTRUCTIONS } from "./protocol.js";

const HOOK_TARGET = "agy-hooks.json";
export const agyWorkspaceCopies = { [HOOKS]: HOOK_TARGET };
const TEMP_PATH = "agy-temp-path";
const NEW_SESSION = "new-session";
export const CLEANUP_ERROR = "agy-cleanup-error";

export class AntigravityExecutionAdapter implements AgentAdapter {
  checkResume(resumeId: string): string | null {
    if (!resumeId.trim() || resumeId === "." || resumeId === ".." || resumeId.includes("\0") || basename(resumeId) !== resumeId) {
      return "Antigravity 原生对话 ID 无效";
    }
    const entry = lstatSync(join(homedir(), AGY_HOME_DIR, "conversations", `${resumeId}.db`), { throwIfNoEntry: false });
    return entry?.isFile() && entry.size > 0 ? null : "Antigravity 原生对话不存在或文件无效";
  }

  resumeTranscript = transcriptPath;

  createSession(input: AgentLaunch): AgentSession {
    return new AgySession(input, agyExecutable(), false);
  }

  paneCommand(input: AgentLaunch): readonly string[] | null {
    const bin = agyExecutable();
    return bin === null ? null : [process.execPath, fileURLToPath(new URL("./client.js", import.meta.url)), "pane", bin, JSON.stringify(input), process.env.REX_BLOCK ?? ""];
  }
}

export async function runAgyPane(input: AgentLaunch, executable: string, parentBlock?: string): Promise<void> {
  await runPaneSession({ dir: input.dir, declared: input.report, resume: input.resume, createSession: () => new AgySession(input, executable, true, parentBlock) });
}

export function cleanAgyRuntime(cwd: string, dir: string): void {
  removeAgyRuntime(cwd, dir);
  const priorError = ifPresent(() => readFileSync(join(dir, CLEANUP_ERROR), "utf8"));
  if (priorError !== undefined) throw new Error(priorError);
}

function ifPresent<T>(operation: () => T): T | undefined {
  try { return operation(); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
}

// 使用者和锁留在主检出的 .knit/.runtime，按 Worktree 名区分。
function updateHook(cwd: string, dir: string, install: boolean): void {
  const generated = join(dir, HOOK_TARGET);
  if (!existsSync(generated)) return;
  const owners = join(dirname(dirname(dir)), "agy-hooks", basename(cwd));
  const ownerName = basename(dir);
  withFileLock(`${owners}.lock`, 5000, () => {
    const hook = join(cwd, HOOKS);
    const owner = join(owners, ownerName);
    const entry = lstatSync(hook, { throwIfNoEntry: false });
    const matches = entry?.isFile() && readFileSync(hook).equals(readFileSync(generated));
    if (install) {
      if (entry && (!matches || !existsSync(owners))) throw new Error(`Worktree 中已有 ${HOOKS}`);
      mkdirSync(owners, { recursive: true });
      writeFileSync(owner, "");
      if (!entry) copyFileSync(generated, hook, constants.COPYFILE_EXCL);
      return;
    }
    const entries = ifPresent(() => readdirSync(owners));
    if (entries?.some((name) => name !== ownerName)) {
      rmSync(owner, { force: true });
      return;
    }
    // 先移除匹配的钩子，后续任一删除步骤中断都可以重做。
    if (entries?.includes(ownerName) && matches) unlinkSync(hook);
    if (entries) {
      rmSync(owner, { force: true });
      rmdirSync(owners);
    }
  }, () => { throw new Error(`无法取得 ${HOOKS} 的文件锁`); });
}

function transcriptPath(id: string): string {
  return join(homedir(), AGY_HOME_DIR, "brain", id, ".system_generated/logs/transcript_full.jsonl");
}

function attemptLog(temp: string) {
  try {
    const log = readFileSync(join(temp, "cli.log"), "utf8");
    const ids = new Set<string>();
    let createdId: string | undefined;
    let forwardedId: string | undefined;
    let confirmation = false;
    for (const line of log.split(/\r?\n/)) {
      const event = /^I\d{4} \d{2}:\d{2}:\d{2}\.\d{6} +\d+ (.+)$/.exec(line)?.[1];
      if (!event) continue;
      if (/^\w+\.go:\d+\] Surfacing tool confirmation: "[\w.-]+" at step \d+$/.test(event)) confirmation = true;
      const creation = /^server\.go:\d+\] Created conversation (\S+) \(backend=\w+\)$/.exec(event)?.[1];
      const forward = /^conversation_manager\.go:\d+\] Forwarding user message to conversation (\S+) \(items=\d+, media=\d+\)$/.exec(event)?.[1];
      const id = creation ?? forward ?? /^conversation_manager\.go:\d+\] Streaming conversation (\S+)$/.exec(event)?.[1];
      if (!id) continue;
      ids.add(id);
      createdId ??= creation;
      forwardedId ??= forward;
    }
    const [id] = ids;
    if (ids.size === 1 && id && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(id)) {
      return { id, created: id === createdId, forwarded: id === forwardedId, confirmation };
    }
  } catch { /* 客户端可能不支持专属日志，或尚未写入。 */ }
  return undefined;
}

function captureNewConversation(dir: string, temp: string): void {
  const log = attemptLog(temp);
  try {
    if (log?.created && log.forwarded && ifPresent(() => readFileSync(join(dir, RUN_FILES.resumeIdFile), "utf8").trim()) !== log.id) {
      const { id } = log;
      const file = transcriptPath(id);
      const entry = lstatSync(file);
      const db = lstatSync(join(homedir(), AGY_HOME_DIR, "conversations", id + ".db"));
      const created = statSync(temp).birthtimeMs;
      if (db.isFile() && db.birthtimeMs >= created && entry.isFile() && entry.birthtimeMs >= created) {
        rememberUsageStart(dir, file, 0, id);
        return;
      }
    }
  } catch { /* 专属日志或新转录可能未生成。 */ }
  logWorkerError(dir, "无法从本次 Antigravity 日志确认新对话，用量可能不完整");
}

function removeAgyRuntime(cwd: string, dir: string): void {
  updateHook(cwd, dir, false);
  const locator = join(dir, TEMP_PATH);
  const path = ifPresent(() => readFileSync(locator, "utf8"));
  if (path === undefined) return;
  const name = basename(path);
  const owned = path === `/private/tmp/${name}` && name.startsWith("knit-agy-");
  if (owned && !existsSync(join(dir, SESSION_FILE_LOCATOR)) && existsSync(join(path, NEW_SESSION))) {
    captureNewConversation(dir, path);
  }
  closeUsage(dir);
  if (owned && name.startsWith(COMMAND_TEMP_PREFIX)) {
    const problem = stopCommandProcesses(commandScope(path));
    if (problem !== null) {
      // 另一进程看到定位文件已删除时，必须能读到这次回收的失败原因。
      atomicWrite({ path: join(dir, CLEANUP_ERROR), data: Buffer.from(problem) });
    }
  }
  if (owned) rmSync(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 30 });
  rmSync(locator, { force: true });
}

class AgySession implements AgentSession {
  private child: ChildProcess | null = null;
  private broker: AgyBroker | null = null;
  private temp: string | null = null;
  private nativeFile: string | null = null;
  private conversationId: string | null = null;
  private activatedPaneId: string | null = null;
  private startupTimer?: NodeJS.Timeout;
  private resumeRange?: ReturnType<typeof openUsageRange>;
  private phase: "idle" | "refresh" | "sending" | "sent" | "active" | "failed" = "idle";
  private refreshTimer?: NodeJS.Timeout;
  private readStartup?: ReturnType<typeof startupLog>;
  private submission?: { child: ChildProcess; result: Promise<string | null> };
  private streamFile: string | null = null;
  private stream?: ReturnType<typeof createWriteStream>;
  private childExited = false;
  private exit?: Promise<void>;
  private drained?: Promise<void>;
  private requestedSubmit = false;
  private stdoutLines?: Interface;
  private stderr = "";
  private turn = Promise.withResolvers<AgentResult>();
  private stopReply: ReturnType<typeof Promise.withResolvers<AgyObject>> | null = null;
  private readonly backgroundErrors: string[] = [];
  private readonly backgroundResponses = new Map<number, { text: string; done: boolean }>();
  private denied: readonly unknown[] = [];
  private transcriptCursor = 0;
  private readonly activity: AgyActivity;
  private activityTimer?: NodeJS.Timeout;
  private closing: Promise<void> | null = null;
  private readonly input: AgentLaunch;
  private readonly original: AgentLaunch;

  constructor(input: AgentLaunch, private readonly executable: string | null, private readonly pane: boolean, private readonly parentBlock?: string) {
    this.original = input;
    this.activity = new AgyActivity(input.dir, input.attemptId);
    this.input = { ...input, cwd: realpathSync.native(input.cwd), root: realpathSync.native(input.root), dir: realpathSync.native(input.dir) };
  }

  get resumeId() { return this.pane ? this.activatedPaneId : this.conversationId; }

  get sessionFile(): string | null { return this.streamFile ?? this.nativeFile; }

  async start(): Promise<string | null> {
    if (this.executable === null) return "找不到 agy";
    try {
      this.temp = mkdtempSync(`/private/tmp/${permits(this.input.capabilities, "exec") ? COMMAND_TEMP_PREFIX : "knit-agy-"}`);
      if (!this.input.resume) writeFileSync(join(this.temp, NEW_SESSION), "");
      writeFileSync(join(this.input.dir, TEMP_PATH), this.temp, { mode: 0o600 });
      this.broker = new AgyBroker(this.input, join(this.temp, "tool.sock"), (event, payload) => this.hook(event, payload), this.activity.record.command);
      await this.broker.start();
      this.writeSettings();
      const command = (event: string) => ({ type: "command", command: this.broker!.hookCommand(event), timeout: 10 });
      const generated = join(this.input.dir, HOOK_TARGET);
      writeFileSync(generated, JSON.stringify({ knit: {
        SessionStart: [command("SessionStart")], PreInvocation: [command("PreInvocation")], Stop: [command("Stop")],
        PreToolUse: [{ matcher: ".*", hooks: [command("PreToolUse")] }],
      } }), { mode: 0o600 });
      mkdirSync(join(this.input.cwd, ".agents"), { recursive: true });
      // agy 1.5.13 ignores hooks linked out of the Worktree.
      updateHook(this.input.cwd, this.input.dir, true);
      return null;
    } catch (error) {
      return String(error);
    }
  }

  prompt(message: string): Promise<AgentResult> {
    if (this.childExited || this.closing || this.phase === "failed") return Promise.resolve({ report: null, failure: "Antigravity 会话已退出，无法继续发送消息" });
    this.requestedSubmit = false;
    this.backgroundResponses.clear();
    this.turn = Promise.withResolvers<AgentResult>();
    if (this.child === null) {
      const first = [
        ...(this.input.resume ? [] : [readFileSync(join(this.input.dir, RUN_FILES.systemFile), "utf8")]),
        TURN_INSTRUCTIONS, message,
      ].join("\n\n");
      this.launch(first);
      if (!this.pane) this.send(first);
    } else if (this.pane) {
      this.stopReply?.resolve({ decision: "continue", reason: `${message}\n\n${TURN_INSTRUCTIONS}` });
    } else {
      this.send(`${message}\n\n回复第一行写 ${SUBMIT}。`);
    }
    return this.turn.promise;
  }

  stop(): Promise<void> {
    this.closing ??= this.close();
    return this.closing;
  }

  private async close(): Promise<void> {
    clearInterval(this.activityTimer);
    clearInterval(this.refreshTimer);
    clearTimeout(this.startupTimer);
    if (this.phase === "sending") this.submission?.child.kill("SIGKILL");
    this.stopReply?.resolve({});
    this.broker?.stop();
    const child = this.child;
    if (child?.pid) {
      const signal = (value: NodeJS.Signals) => this.pane ? !this.childExited && child.kill(value) :
        signalProcessGroup(child.pid!, value, { exited: this.childExited });
      signal("SIGTERM");
      const force = setTimeout(() => signal("SIGKILL"), 2000);
      await this.exit;
      clearTimeout(force);
      if (!this.pane) signal("SIGKILL");
    }
    await this.submission?.result;
    await this.drained;
    this.stdoutLines?.close();
    if (this.stream) {
      this.stream.end();
      await finished(this.stream).catch((error: Error) => {
        atomicWrite({ path: join(this.original.dir, CLEANUP_ERROR), data: Buffer.from(`Antigravity 后台日志写入失败：${error.message}`) });
      });
    }
    try {
      removeAgyRuntime(this.original.cwd, this.original.dir);
    } catch (error) {
      // 窗格可能已发布了报告，后台结算仍需读到清理失败的原因。
      atomicWrite({ path: join(this.original.dir, CLEANUP_ERROR), data: Buffer.from(errorText(error)) });
    }
  }

  private writeSettings(): void {
    const nativeSettings = join(homedir(), AGY_HOME_DIR, "settings.json");
    const nativePermissions = existsSync(nativeSettings) ? object(object(readFileSync(nativeSettings, "utf8"))?.permissions) : null;
    const handoff = permits(this.input.capabilities, "read") ? handoffReadPaths(this.input.root) : [];
    const exec = permits(this.input.capabilities, "exec");
    writeFileSync(join(this.temp!, AGY_SETTINGS), JSON.stringify({
      trustedWorkspaces: [this.input.cwd], enableTerminalSandbox: false, allowNonWorkspaceAccess: false,
      toolPermission: "request-review", disableSlashCommands: true, agentMode: "", statusLine: { enabled: false }, title: { enabled: false },
      permissions: {
        ...nativePermissions,
        ask: [],
        allow: [
          ...(Array.isArray(nativePermissions?.allow) ? nativePermissions.allow : []),
          ...(exec ? [`command(${this.broker!.commandPrefix})`] : []),
          ...handoff.map((path) => `read_file(${path})`),
          ...(permits(this.input.capabilities, "read") ? [`read_file(${this.input.cwd})`] : []),
          ...(permits(this.input.capabilities, "write") ? [`write_file(${this.input.cwd})`] : []),
        ],
        deny: [
          ...(Array.isArray(nativePermissions?.deny) ? nativePermissions.deny : []),
          ...handoff.map((path) => `write_file(${path})`),
          `read_file(${this.input.dir})`,
          ...(permits(this.input.capabilities, "read") ? [] : ["read_file(*)"]),
          ...(permits(this.input.capabilities, "write") ? [] : ["write_file(*)"]),
          ...(permits(this.input.capabilities, "exec") ? [] : ["command(*)"]),
          ...(permits(this.input.capabilities, "external") ? [] : ["mcp(*)"]),
          ...(permits(this.input.capabilities, "network") ? [] : ["read_url(*)", "execute_url(*)"]),
        ],
      },
    }));
  }

  private launch(first: string): void {
    const dir = join(this.input.dir, "session");
    mkdirSync(dir, { recursive: true });
    const profile = sandboxProfile({ cwd: this.input.cwd, dir: this.input.dir, paths: this.input.protectedPaths ?? [],
      cli: { home: homedir(), temporary: this.temp!, external: permits(this.input.capabilities, "external") },
      network: true, write: permits(this.input.capabilities, "write") });
    const env = Object.fromEntries(Object.entries(executorEnv()).filter(([key]) => !key.startsWith("PI_")));
    const logArgs: string[] = [];
    if (this.pane && this.input.resume) this.resumeRange = openUsageRange(this.input.dir, this.input.resume.resumeId);
    if (this.pane || !this.input.resume) {
      const help = spawnSync(SANDBOX, ["-p", "(version 1)(allow default)(deny file-write*)(deny network*)", this.executable!, "--help"],
        { cwd: this.input.cwd, env, encoding: "utf8", timeout: 5000 });
      if (help.status === 0 && /^\s*--log-file(?:\s|$)/m.test(help.stdout + help.stderr)) logArgs.push("--log-file", join(this.temp!, "cli.log"));
    }
    if (this.pane && !logArgs.length) return this.startupError("Antigravity 窗格就绪检测失败：无法确认 agy 支持 --log-file，任务尚未发送");
    const submit = this.pane ? rexSubmission(this.parentBlock) : undefined;
    if (typeof submit === "string") return this.startupError(`Antigravity 窗格首条提交不可用：${submit}，任务尚未发送`);
    this.startupTimer = setTimeout(() => this.startupEnded(this.pane ? "Antigravity 窗格启动静默（30 秒内未收到有效钩子）" :
      this.input.resume ? "等待 Antigravity 确认恢复的原生对话超时" :
        "Antigravity 启动后 30 秒内未收到客户端事件，请检查 agy 登录状态和启动日志"), 30_000);
    const child = spawn(SANDBOX, ["-p", profile, this.executable!, "--settings", join(this.temp!, AGY_SETTINGS), ...logArgs,
      ...(this.input.resume ? ["--conversation", this.input.resume.resumeId] : []),
      ...(this.input.model === null ? [] : [`--model=${this.input.model}`]),
      ...(this.input.thinking === null ? [] : [`--effort=${this.input.thinking}`]),
      ...(this.pane ? [] : ["--disable-slash-commands", "--input-format", "stream-json", "--output-format", "stream-json"]),
    ], { cwd: this.input.cwd, detached: !this.pane, env: { ...env, ...this.broker!.hookEnv,
      TMPDIR: this.temp!, AGY_CLI_DISABLE_AUTO_UPDATE: "true" }, stdio: this.pane ? "inherit" : "pipe" });
    this.child = child;
    if (submit) {
      this.phase = "refresh";
      const read = startupLog(this.temp!, this.input.resume?.resumeId);
      this.readStartup = read;
      this.refreshTimer = setInterval(() => {
        if (this.phase !== "refresh" || this.closing || this.childExited || child.exitCode !== null || child.signalCode !== null) return;
        const event = read();
        if (!event) return;
        clearInterval(this.refreshTimer);
        if (event !== "ready") return this.refreshFailed(event);
        this.phase = "sending";
        try {
          this.submission = submit(first);
        } catch {
          return this.startupError("Antigravity 首条提交失败：无法启动 rex send，任务尚未发送");
        }
        void this.submission.result.then((error) => {
          if (this.closing || this.phase !== "sending") return;
          if (error) return this.startupError(`Antigravity 首条提交失败：${error}`);
          this.phase = "sent";
        });
      }, 100);
    }
    if (this.input.attemptId) {
      if (logArgs.length) this.activity.dedicatedLog(this.temp!);
      this.activityTimer = setInterval(() => this.activity.poll(), 1000).unref();
    }
    const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
    this.exit = new Promise<void>((resolve) => {
      const exited = () => {
        this.childExited = true;
        clearInterval(this.refreshTimer);
        clearInterval(this.activityTimer);
        resolve();
      };
      child.once("exit", exited);
      child.once("error", (error) => { exited(); this.startupEnded(`Antigravity 启动失败：${error.message}`); });
    });
    this.drained = this.exit.then(async () => {
      // 给日志尾行一次排空机会，脱离进程组的后代也可能继续持有管道。
      const timeout = setTimeout(() => { child.stdout?.destroy(); child.stderr?.destroy(); }, 250);
      await closed;
      clearTimeout(timeout);
      this.startupEnded(this.pane && (child.exitCode === 0 || child.signalCode === "SIGHUP" || child.signalCode === "SIGTERM")
        ? "执行者的窗格关掉了，没有交报告" : `Antigravity 会话退出（${child.signalCode ?? child.exitCode}）${this.stderr.trim() ? `：${this.stderr.trim()}` : ""}`);
    });
    if (!this.pane) {
      this.streamFile = join(dir, "agy.jsonl");
      const stream = createWriteStream(this.streamFile, { flags: "a" });
      this.stream = stream;
      child.stdin!.on("error", (error) => this.startupError(`Antigravity 输入已关闭：${error.message}`));
      child.stderr!.setEncoding("utf8").on("data", (data: string) => { this.stderr = (this.stderr + data).slice(-8192); });
      const stdout = child.stdout!;
      this.stdoutLines = createInterface({ input: stdout });
      stream.on("error", (error) => {
        this.startupError(`Antigravity 后台日志写入失败：${error.message}`);
        stdout.resume();
      });
      this.stdoutLines.on("line", (line: string) => {
        if (!stream.destroyed && !stream.write(`${line}\n`) && !stdout.isPaused()) {
          stdout.pause();
          stream.once("drain", () => stdout.resume());
        }
        this.background(line);
      });
    }
  }

  private refreshFailed(event: "ready" | "failed" | "missing" | undefined, failure?: string): void {
    if (event === "missing" && !this.conversationId && !this.paneActivity()) {
      return this.startupError("Antigravity 确认原对话不存在，任务尚未发送", true);
    }
    const reason = event === "failed" ? "首次实验配置刷新失败" : event === "missing" ? "恢复对话状态冲突" :
      failure ?? (event === "ready" ? "启动到期前未能提交" : "30 秒内未识别到实验配置刷新成功日志");
    this.startupError(`Antigravity 窗格等待就绪失败：${reason}，任务尚未发送`);
  }

  private startupEnded(failure: string): void {
    if (!this.pane) return this.startupError(failure);
    if (this.closing || this.phase === "failed") return;
    if (this.phase === "refresh") {
      return this.refreshFailed(this.readStartup!(), this.childExited ? failure : undefined);
    }
    if (this.phase === "sent" || this.phase === "sending") {
      const activity = this.paneActivity();
      if (activity) return this.startupError(`执行者启动失败：Antigravity 钩子控制通道未激活（${activity}）`);
      if (this.phase === "sending") {
        return this.startupError(`Antigravity 首条提交未确认：${this.childExited ? failure : "启动超时"}，任务送达未知`);
      }
      if (this.childExited) return this.startupError(`Antigravity 窗格启动静默（任务已提交，未收到有效钩子）：${failure}`);
    }
    this.startupError(failure);
  }

  private paneActivity(): string | undefined {
    const id = this.input.resume?.resumeId;
    if (this.resumeRange) {
      const { file, start } = this.resumeRange;
      try {
        const { rows } = transcriptRows(file, start, "skip");
        if (rows.some((row) => row.type === "PLANNER_RESPONSE" && row.source === "MODEL" &&
          (row.conversation_id === undefined || row.conversation_id === id) &&
          (row.state === "DONE" || typeof row.content === "string" && row.content.trim()))) return "PLANNER_RESPONSE";
      } catch { /* 转录不可读时仍可核对本次专属日志。 */ }
    }
    const log = attemptLog(this.temp!);
    if (!log || (id ? log.id !== id : !log.created)) return undefined;
    if (log.confirmation) return "工具确认";
    return log.forwarded ? "消息转发" : undefined;
  }

  private startupError(failure: string, allowFallback = !this.pane): void {
    if (this.pane) {
      if (this.phase === "sending") this.submission?.child.kill("SIGKILL");
      this.phase = "failed";
      clearInterval(this.refreshTimer);
      clearTimeout(this.startupTimer);
    }
    this.turn.resolve({ report: null, failure, ...(allowFallback && this.input.resume && !this.conversationId ? { startupFailure: true } : {}) });
  }

  private observeConversation(id: unknown): boolean {
    if (typeof id !== "string" || !id.trim()) {
      if (!this.input.resume && !this.pane) clearTimeout(this.startupTimer);
      return true;
    }
    const expected = this.input.resume?.resumeId ?? (this.pane ? this.conversationId : null);
    if (expected && id !== expected) {
      if (this.pane) this.startupError("执行者启动失败：Antigravity 原生对话身份冲突，钩子对话 ID 与请求不一致");
      else this.startupError(`Antigravity 打开的原生对话 ${id} 与请求不一致`);
      return false;
    }
    if (!this.pane) clearTimeout(this.startupTimer);
    this.conversationId = id;
    return true;
  }

  private send(message: string): void {
    this.backgroundResponses.clear();
    this.child!.stdin!.write(`${JSON.stringify({ event: "user", message: { content: message } })}\n`);
  }

  private recordBackgroundResponse(step: AgyObject): void {
    const index = typeof step.step_index === "number" ? step.step_index : -1;
    const current = this.backgroundResponses.get(index) ?? { text: "", done: false };
    const delta = typeof step.text_delta === "string" ? step.text_delta : null;
    const full = typeof step.text === "string" ? step.text : typeof step.content === "string" ? step.content : null;
    const text = delta !== null ? `${current.text}${delta}` : full !== null && full.length > 0 ? full : current.text;
    this.backgroundResponses.set(index, { text, done: current.done || step.state === "DONE" });
  }

  private takeBackgroundResponse(): string | undefined {
    const entries = [...this.backgroundResponses.entries()].sort(([a], [b]) => a - b).map(([, entry]) => entry).filter((entry) => entry.text.trim().length > 0);
    this.backgroundResponses.clear();
    return entries.findLast((entry) => entry.done)?.text ?? entries.at(-1)?.text;
  }

  private background(line: string): void {
    const event = object(line);
    if (!event || typeof event.event !== "string") return;
    const result = object(event.result) ?? {};
    const failedResult = event.event === "result" && result.status !== "SUCCESS";
    const ranBeforeFailure = failedResult && typeof result.num_turns === "number" && result.num_turns > 0;
    const error = protocolErrorText(result.error);
    if (this.input.resume && !this.conversationId && failedResult && !ranBeforeFailure) {
      // agy 1.5.20+ 在恢复失败的回执里也会回显请求的对话 ID。
      const unavailable = /\bconversation(?:\s+(?:"[^"\n]*"|'[^'\n]*'|[\w-]+))?\s+(?:not found|does not exist)\b|\b(?:failed to|unable to|cannot|could not) (?:open|load|resume) (?:the )?(?:requested )?conversation\b/i;
      if (result.num_turns === 0 || unavailable.test(error)) return this.startupError(error || String(result.status ?? "缺少后台状态"));
    }
    if (!this.observeConversation(event.conversation_id ?? result.conversation_id)) return;
    const step = object(event?.step_update);
    if (event?.event === "step_update" && step?.state === "ERROR") {
      const error = protocolErrorText(object(step.tool_info)?.error);
      if (error) this.backgroundErrors.push(error);
    }
    if (event.event === "step_update" && step) this.activity.step(step);
    if (event?.event === "step_update" && step?.step_type === "agent_response") this.recordBackgroundResponse(step);
    if (event.event !== "result") return;
    if (this.input.resume && !this.conversationId && !ranBeforeFailure) return this.startupError(error || "Antigravity 未确认原生对话 ID");
    const streamResponse = this.takeBackgroundResponse();
    const denied = Array.isArray(result.denied_actions) ? result.denied_actions : [];
    const currentDenied = denied.slice(this.denied.every((entry, index) => JSON.stringify(entry) === JSON.stringify(denied[index])) ? this.denied.length : 0);
    this.denied = denied;
    const errors = this.backgroundErrors.splice(0);
    if (result.status === "SUCCESS" && error) errors.push(error);
    const failure = result.status === "SUCCESS" ? "" : error || String(result.status ?? "缺少后台状态");
    const response = result.status === "SUCCESS" && !hasProtocolMarker(result.response) && streamResponse !== undefined
      ? streamResponse : result.response;
    const outcome = resultOf(response, errors, currentDenied, failure);
    if (outcome !== null) return this.turn.resolve(outcome);
    if (this.requestedSubmit) return this.turn.resolve({ report: null, failure: `Antigravity 后台追问后仍未以 ${SUBMIT} 提交报告` });
    this.requestedSubmit = true;
    this.send(`后台无法接收交互输入。请完成工作，在回复第一行写 ${SUBMIT}，其余行输出完整报告。`);
  }

  private get paneEnded() {
    return this.phase === "idle" || this.phase === "failed" || !!this.closing || this.childExited;
  }

  private async hook(event: string, payload: AgyObject): Promise<AgyObject> {
    if (this.pane) {
      if (this.paneEnded) return { decision: "deny", reason: "窗格执行已结束" };
      if (typeof payload.conversationId !== "string" || !/^[\w-]+$/.test(payload.conversationId)) {
        return { decision: "deny", reason: "Antigravity 窗格未确认原生对话 ID" };
      }
      if (event !== "SessionStart" && event !== "PreInvocation" && event !== "PreToolUse" && event !== "Stop") {
        return { decision: "deny", reason: "无法识别的 Antigravity 钩子" };
      }
      if (this.phase === "refresh" && event !== "SessionStart" && event !== "PreInvocation") {
        return { decision: "deny", reason: "Antigravity 窗格任务尚未发送" };
      }
    }
    if (!this.observeConversation(payload.conversationId)) return { decision: "deny", reason: "恢复的对话 ID 不匹配" };
    if (this.pane && this.phase !== "refresh") {
      if (this.phase === "sending") {
        const failure = await this.submission!.result;
        if (failure || this.paneEnded) return { decision: "deny", reason: "窗格首条提交未确认" };
      }
      clearTimeout(this.startupTimer);
      this.phase = "active";
      this.activatedPaneId = this.conversationId;
    }
    if (typeof payload.transcriptPath === "string" && payload.transcriptPath.trim()) {
      const path = resolve(this.input.cwd, payload.transcriptPath.replace(/^~\//, `${homedir()}/`));
      const file = this.pane && this.input.resume ? resolveWithMissingTail(path) ?? path : path;
      if (file !== this.nativeFile) {
        const initialEvent = event === "SessionStart" || event === "PreInvocation";
        atomicWrite({ path: join(this.input.dir, SESSION_FILE_LOCATOR), data: Buffer.from(file) });
        this.nativeFile = file;
        this.transcriptCursor = 0;
        if (this.input.resume && (initialEvent || this.pane) && existsSync(file)) {
          this.transcriptCursor = !initialEvent && this.resumeRange?.file === file ? this.resumeRange.start : statSync(file).size;
        }
        if (initialEvent || !this.input.resume) {
          rememberUsageStart(this.input.dir, file, this.transcriptCursor, this.conversationId ?? undefined);
        }
      }
    }
    if (this.pane && this.input.attemptId && this.conversationId) {
      const file = transcriptPath(this.conversationId);
      if (file === this.nativeFile) this.activity.conversation(file, this.transcriptCursor, this.conversationId);
    }
    if (event === "PreToolUse") this.activity.record.progress("tool");
    if (!this.pane || event !== "Stop" || payload.fullyIdle !== true) return {};
    const reason = protocolErrorText(payload.error);
    const termination = typeof payload.terminationReason === "string" ? payload.terminationReason : "";
    if (/abort|cancel|interrupt/i.test(termination)) return {};
    const file = this.nativeFile;
    const turn = file && existsSync(file) ? transcriptTurn(file, this.transcriptCursor) :
      { response: undefined, errors: [], denied: [], cursor: 0 };
    this.transcriptCursor = turn.cursor;
    const errors = permissionError(reason) ? [...turn.errors, reason] : turn.errors;
    const failure = permissionError(reason) ? "" : reason || (/error|max_steps_exceeded|terminal_custom_hook/i.test(termination) ? termination : "");
    const outcome = resultOf(turn.response, errors, turn.denied, failure);
    if (outcome === null) return {};
    this.stopReply = Promise.withResolvers<AgyObject>();
    this.turn.resolve(outcome);
    return this.stopReply.promise;
  }
}
