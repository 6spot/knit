import { addAbortSignal } from "node:stream";
import { text } from "node:stream/consumers";
import { createConnection } from "node:net";
import { createInterface } from "node:readline";
import type { AgentLaunch } from "../../contracts/agent.js";
import { isRecord } from "../../contracts/primitives.js";
import { object } from "./protocol.js";

async function hook(event: string, timeoutMs: number): Promise<void> {
  const preToolUse = event === "PreToolUse";
  const signal = preToolUse ? AbortSignal.timeout(timeoutMs) : undefined;
  try {
    const input = await text(signal ? addAbortSignal(signal, process.stdin) : process.stdin);
    const payload = object(input);
    if (preToolUse && !payload) throw new Error("PreToolUse 输入缺少有效的 JSON 对象");
    const socket = createConnection(process.env.KNIT_AGY_SOCKET!);
    if (signal) addAbortSignal(signal, socket);
    socket.end(JSON.stringify({ kind: "hook", event, key: process.env.KNIT_AGY_HOOK_KEY, payload }));
    const raw = await text(socket);
    if (!raw.trim()) throw new Error("Broker 回执为空");
    const response: unknown = JSON.parse(raw);
    if (!isRecord(response)) throw new Error("Broker 回执不是 JSON 对象");
    if ("error" in response) throw new Error(`Broker 返回错误：${JSON.stringify(response.error)}`);
    if (preToolUse && !["allow", "auto_approve", "deny"].some((decision) => decision === response.decision)) {
      throw new Error("Broker 回执缺少有效的 decision");
    }
    console.log(JSON.stringify(response));
  } catch (error) {
    const reason = signal?.aborted ? `PreToolUse 钩子超时（${timeoutMs} 毫秒）` : error instanceof Error ? error.message : String(error);
    if (preToolUse) {
      console.log(JSON.stringify({ decision: "deny", reason: `Knit：${reason}` }));
      return;
    }
    console.error(reason);
    process.exitCode = 1;
  }
}

async function main(): Promise<void> {
  const [kind, target, argument, parentBlock] = process.argv.slice(2);
  if (kind === "pane") {
    // Rex delivers terminal interrupts to the native client in the same process group.
    process.on("SIGINT", () => {});
    const { runAgyPane } = await import("./execution.js");
    return runAgyPane(JSON.parse(argument!) as AgentLaunch, target!, parentBlock);
  }

  if (kind === "hook") {
    const timeout = Number(argument);
    return hook(target!, Number.isInteger(timeout) && timeout > 0 && timeout < 8000 ? timeout : 8000);
  }
  const socket = createConnection(target!);
  socket.on("error", (error) => { console.error(error.message); process.exitCode = 1; });
  if (kind === "command") {
    process.exitCode = 1;
    createInterface({ input: socket }).on("line", (line) => {
      const reply = object(line);
      if (typeof reply?.stdout === "string") process.stdout.write(Buffer.from(reply.stdout, "base64"));
      if (typeof reply?.stderr === "string") process.stderr.write(Buffer.from(reply.stderr, "base64"));
      if (typeof reply?.error === "string") console.error(reply.error);
      if (typeof reply?.code === "number") process.exitCode = reply.code;
    });
    socket.write(`${JSON.stringify({ kind, key: argument })}\n`);
  }
}

await main();
