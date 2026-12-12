import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer, type Socket } from "node:net";
import { once } from "node:events";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { resolveWithMissingTail } from "../../infrastructure/paths.js";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import type { AgentLaunch } from "../../contracts/agent.js";
import { executorEnv, shellQuote, signalProcessGroup } from "../../infrastructure/process.js";
import { COMMAND_CLIENT, commandSandboxProfile, commandScope, commandScopeRule, handoffReadPaths, inside, permits, SANDBOX, stopCommandProcessesAsync, WORKSPACE_CONTROL } from "./isolation.js";
import { object, type AgyObject } from "./protocol.js";

const entry = fileURLToPath(new URL("./client.js", import.meta.url));
const READ_TOOLS = new Set(["read_file", "view_file", "list_dir", "find_by_name", "grep_search"]);
const WRITE_TOOLS = new Set(["write_file", "write_to_file", "edit_file", "replace_file_content", "multi_replace_file_content", "sed_file"]);
const NETWORK_TOOLS = new Set(["search_web", "read_url_content", "open_browser_url", "read_browser_page", "browser_subagent"]);
const EXTERNAL_TOOLS = new Set(["call_mcp_tool", "list_resources", "read_resource", "list_plugin_accounts"]);
const LOCAL_TOOLS = new Set(["ask_question", "finish", "list_permissions", "update_steps", "wait", "wait_5_seconds"]);

export class AgyBroker {
  private readonly hooksKey = randomUUID();
  private readonly pending = new Map<string, { command: string; cwd: string; expiry: NodeJS.Timeout }>();
  private readonly commands = new Set<ChildProcess>();
  private readonly connections = new Set<Socket>();
  private readonly profile: () => string;
  private readonly server = createServer({ allowHalfOpen: true }, (socket) => this.accept(socket));

  constructor(
    private readonly launch: AgentLaunch,
    private readonly socketPath: string,
    private readonly handle: (event: string, payload: AgyObject) => Promise<AgyObject>,
    private readonly commandActivity?: (active: boolean) => void,
  ) {
    this.profile = commandSandboxProfile({ cwd: launch.cwd, dir: launch.dir, paths: launch.protectedPaths ?? [],
      command: { socket: socketPath, temporary: this.commandTemp }, network: permits(launch.capabilities, "network"), write: permits(launch.capabilities, "write") });
  }

  private get commandTemp(): string {
    return join(dirname(this.socketPath), "tmp");
  }

  get commandPrefix(): string {
    return join(dirname(this.socketPath), COMMAND_CLIENT);
  }

  get hookEnv() {
    return { KNIT_AGY_SOCKET: this.socketPath, KNIT_AGY_HOOK_KEY: this.hooksKey };
  }

  hookCommand(event: string): string {
    return [process.execPath, entry, "hook", event].map(shellQuote).join(" ");
  }

  async start(): Promise<void> {
    if (permits(this.launch.capabilities, "exec")) {
      mkdirSync(this.commandTemp, { mode: 0o700 });
      const client = [process.execPath, entry, "command", this.socketPath].map(shellQuote).join(" ");
      writeFileSync(this.commandPrefix, `#!/bin/sh
exec ${client} "$KNIT_AGY_REQUEST"
`, { mode: 0o500, flag: "wx" });
    }
    this.server.listen(this.socketPath);
    await once(this.server, "listening");
  }

  stop(): void {
    this.pending.forEach(({ expiry }) => clearTimeout(expiry));
    this.pending.clear();
    this.commands.forEach(killCommand);
    this.connections.forEach((socket) => socket.destroy());
    this.server.close();
  }

  private accept(socket: Socket): void {
    this.connections.add(socket);
    socket.on("close", () => this.connections.delete(socket));
    socket.on("error", () => socket.destroy());
    const requests = createInterface({ input: socket });
    requests.on("error", () => socket.destroy());
    requests.once("line", (line: string) => {
      requests.close();
      socket.resume(); // 继续接收客户端断开事件。
      const request = object(line);
      if (request?.kind === "command" && typeof request.key === "string") {
        try { this.runCommand(socket, request.key); } catch (error) { socket.end(`${JSON.stringify({ error: String(error) })}\n`); }
        return;
      }
      if (request?.kind !== "hook" || request.key !== this.hooksKey || typeof request.event !== "string") {
        if (!socket.destroyed && !socket.writableEnded) socket.end(JSON.stringify({ error: "没有有效的 Knit 执行授权" }));
        return;
      }
      const payload = object(request.payload) ?? {};
      const reply = this.handle(request.event, payload).then((result) => {
        if (request.event !== "PreToolUse" || result.decision === "deny" || socket.destroyed) return result;
        return this.gate(payload);
      });
      void reply.then((result) => {
        if (!socket.destroyed && !socket.writableEnded) socket.end(JSON.stringify(result));
      }, (error: unknown) => {
        if (!socket.destroyed && !socket.writableEnded) socket.end(JSON.stringify({ error: String(error) }));
      });
    });
  }

  private gate(payload: AgyObject): AgyObject {
    const tool = object(payload.toolCall);
    const args = object(tool?.args) ?? {};
    const name = typeof tool?.name === "string" ? tool.name : "";
    const deny = (reason: string) => ({ decision: "deny", reason: `Knit：${name} ${reason}` });
    if (LOCAL_TOOLS.has(name)) return { decision: "allow" };
    if (READ_TOOLS.has(name)) {
      if (!permits(this.launch.capabilities, "read")) return deny("需要 read");
      const path = args.AbsolutePath ?? args.Path ?? args.DirectoryPath ?? args.SearchDirectory ?? args.SearchPath;
      if (typeof path !== "string" || !path.trim()) return deny("缺少读取路径");
      const real = this.realPath(resolve(this.launch.cwd, path));
      const roots = [this.launch.cwd, ...handoffReadPaths(this.launch.root)];
      if (real === null || !roots.some((root) => inside(root, real)) || inside(this.launch.dir, real)) {
        return deny("只允许读取 Worktree 和主检出的交接资料");
      }
      if ((name === "find_by_name" || name === "grep_search") && inside(real, this.launch.dir) && real !== this.launch.cwd) {
        return deny("搜索范围包含本次执行目录");
      }
      return { decision: "allow" };
    }
    if (WRITE_TOOLS.has(name)) {
      if (!permits(this.launch.capabilities, "write")) return deny("需要 write");
      const path = name === "edit_file" ? args.Path : args.TargetFile ?? args.Path ?? args.AbsolutePath ?? args.FilePath;
      return typeof path === "string" && this.writePath(path) ? { decision: "allow" } : deny("只允许写入 Worktree 中的项目文件");
    }
    if (name === "run_command") {
      if (!permits(this.launch.capabilities, "exec")) return deny("需要 exec");
      if (typeof args.CommandLine !== "string" || !args.CommandLine.trim() || args.RunPersistent || args.RequestedTerminalID || args.IsDaemon) {
        return deny("需要普通命令及工作目录，Knit 管理命令的生命周期");
      }
      const cwd = typeof args.Cwd === "string" && args.Cwd ? this.realPath(resolve(this.launch.cwd, args.Cwd)) : this.launch.cwd;
      if (cwd === null || !inside(this.launch.cwd, cwd)) return deny("工作目录必须在 Worktree 内");
      const key = randomUUID();
      // agy 拒绝命令后不会调用转发入口，未领取的授权自行过期。
      const expiry = setTimeout(() => this.pending.delete(key), 5 * 60_000).unref();
      this.pending.set(key, { command: args.CommandLine, cwd, expiry });
      return {
        decision: "auto_approve",
        reason: `执行命令 ${args.CommandLine}`,
        permissionOverrides: [`command(${args.CommandLine})`],
        // Keep the forwarding executable's permission target independent of the one-time key.
        overwrite: { CommandLine: `KNIT_AGY_REQUEST=${key} ${this.commandPrefix}` },
      };
    }
    if (name === "command_status" || (name === "manage_task" && (args.Action === "status" || args.Action === "list" || args.Action === "kill"))) {
      return permits(this.launch.capabilities, "exec") ? { decision: "allow" } : deny("需要 exec");
    }
    if (NETWORK_TOOLS.has(name)) return permits(this.launch.capabilities, "network") ? { decision: "allow" } : deny("需要 network");
    if (EXTERNAL_TOOLS.has(name)) return permits(this.launch.capabilities, "external") ? { decision: "allow" } : deny("需要 external");
    return deny("没有可以落实能力上限的执行入口");
  }

  private realPath(path: string): string | null {
    try { return realpathSync.native(path); } catch { return null; }
  }

  private writePath(path: string): boolean {
    const absolute = resolve(this.launch.cwd, path);
    const protectedPaths = [...WORKSPACE_CONTROL, ...(this.launch.protectedPaths ?? [])];
    const allowed = (candidate: string) => inside(this.launch.cwd, candidate) &&
      !protectedPaths.some((protectedPath) => inside(resolve(this.launch.cwd, protectedPath), candidate));
    const pathInWorktree = resolveWithMissingTail(absolute);
    return pathInWorktree !== null && allowed(pathInWorktree);
  }

  private runCommand(socket: Socket, key: string): void {
    const request = this.pending.get(key);
    if (request === undefined) {
      if (!socket.destroyed && !socket.writableEnded) socket.end(JSON.stringify({ error: "命令未获授权或已执行" }));
      return;
    }
    clearTimeout(request.expiry);
    this.pending.delete(key);
    const scope = commandScope(dirname(this.socketPath));
    const command = `${scope}.${key}`;
    // macOS Bash 3.2 ignores TMPDIR for here-docs. System ksh supports them in a read-only cwd.
    const env = executorEnv();
    delete env.KNIT_AGY_SOCKET;
    delete env.KNIT_AGY_HOOK_KEY;
    const child = spawn(SANDBOX, ["-p", `${this.profile()}\n${commandScopeRule(scope)}\n${commandScopeRule(command)}`, "/bin/ksh", "-c", request.command], {
      cwd: request.cwd, detached: true, stdio: ["ignore", "pipe", "pipe"],
      env: { ...env, PWD: request.cwd, TMPDIR: this.commandTemp },
    });
    this.commands.add(child);
    this.commandActivity?.(true);
    const resume = () => { child.stdout.resume(); child.stderr.resume(); };
    const forward = (channel: "stdout" | "stderr", data: Buffer) => {
      if (socket.destroyed || socket.writableEnded) return;
      if (!socket.write(`${JSON.stringify({ [channel]: data.toString("base64") })}\n`) && !child[channel].isPaused()) {
        child.stdout.pause();
        child.stderr.pause();
        socket.once("drain", resume);
      }
    };
    child.stdout.on("data", (data: Buffer) => forward("stdout", data));
    child.stderr.on("data", (data: Buffer) => forward("stderr", data));
    // manage_task kill closes the forwarding client. Reap descendants by scope on exit.
    const disconnect = () => {
      socket.removeListener("drain", resume);
      killCommand(child);
      resume();
    };
    // command 客户端保持写端打开。EOF 表示转发进程已经断开。
    socket.once("end", () => socket.destroy());
    socket.once("close", disconnect);
    let cleanup: Promise<string | null> | undefined;
    child.once("exit", () => {
      cleanup = stopCommandProcessesAsync(command).then((error) => {
        // 回收失败时后代仍可能持有管道，放开管道让 close 能回报错误。
        if (error !== null) {
          child.stdout.destroy();
          child.stderr.destroy();
        }
        return error;
      });
    });
    child.once("error", (error) => {
      this.commands.delete(child);
      this.commandActivity?.(this.commands.size > 0);
      if (!socket.destroyed && !socket.writableEnded) socket.end(`${JSON.stringify({ error: error.message })}\n`);
    });
    child.once("close", async (code) => {
      this.commands.delete(child);
      this.commandActivity?.(this.commands.size > 0);
      socket.removeListener("close", disconnect);
      const error = await cleanup;
      if (socket.destroyed || socket.writableEnded) {
        if (error) console.error(error);
        return;
      }
      socket.end(`${JSON.stringify(error ? { error } : { code: code ?? 1 })}\n`);
    });
  }
}

function killCommand(child: ChildProcess): void {
  if (child.pid) signalProcessGroup(child.pid, "SIGKILL", { exited: child.exitCode !== null || child.signalCode !== null });
}
