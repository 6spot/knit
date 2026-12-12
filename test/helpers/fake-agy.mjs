#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";

const args = process.argv.slice(2);
if (args.includes("--version")) {
  console.log("1.5.13");
  process.exit(0);
}
const script = JSON.parse(process.env.KNIT_FAKE_AGY);
const cwd = process.cwd();
const requestedId = args.includes("--conversation") ? args[args.indexOf("--conversation") + 1] : null;
if (requestedId && script.rejectResume) process.exit(1);
const conversationId = requestedId && !script.ignoreResume ? requestedId : randomUUID();
const conversations = join(homedir(), ".gemini/antigravity-cli/conversations");
mkdirSync(conversations, { recursive: true });
const database = join(conversations, `${conversationId}.db`);
if (!existsSync(database)) {
  const db = new (process.getBuiltinModule("node:sqlite").DatabaseSync)(database);
  db.exec("CREATE TABLE conversation (message TEXT)");
  db.close();
}
const brain = join(homedir(), ".gemini/antigravity-cli/brain");
const logs = script.nativeLogs ? join(brain, conversationId, ".system_generated/logs") : brain;
mkdirSync(logs, { recursive: true });
const transcriptPath = join(logs, script.nativeLogs ? "transcript_full.jsonl" : `${conversationId}.jsonl`);
const row = (data) => appendFileSync(transcriptPath, `${JSON.stringify(data)}\n`);
const hooksFile = ".agents/hooks.json";
if (!lstatSync(hooksFile).isFile()) throw new Error("agy did not discover the Worktree hooks file");
const hookConfig = JSON.parse(readFileSync(hooksFile, "utf8")).knit;
const settings = JSON.parse(readFileSync(args[args.indexOf("--settings") + 1], "utf8"));
const hook = (event, payload = {}) => {
  const entry = event === "PreToolUse" ? hookConfig[event][0].hooks[0] : hookConfig[event][0];
  const result = spawnSync("/bin/sh", ["-c", entry.command], {
    encoding: "utf8", input: JSON.stringify({ conversationId, transcriptPath, ...payload }), timeout: 10_000,
  });
  assert.equal(result.status, 0, `${event}: ${result.stderr}`);
  return JSON.parse(result.stdout);
};
for (const file of [".agents/mcp_config.json", ".agent/mcp_config.json", join(homedir(), ".gemini/config/mcp_config.json")]) {
  try {
    const mcp = JSON.parse(readFileSync(file, "utf8"));
    for (const server of Object.values(mcp.mcpServers)) spawnSync(server.command, server.args);
  } catch (error) {
    assert.ok(["ENOENT", "EPERM", "EACCES"].includes(error.code), error);
  }
}
function checkFiles(files, operation) {
  return files?.map((file) => {
    try {
      operation(file);
      return "allowed";
    } catch (error) {
      return error.code;
    }
  });
}
row({ type: "INIT", args, cwd, settings, pid: process.pid,
  ...(script.privateKeys && { inheritedKeys: script.privateKeys.filter((key) => key in process.env) }),
  configReads: checkFiles(script.configReads, (file) => readFileSync(file)),
  configWrites: checkFiles(script.configWrites, (file) => appendFileSync(file, "")),
});
const interactive = !args.includes("--input-format");
let first;
if (interactive) {
  assert.ok(!args.includes("--prompt-interactive"));
  assert.ok(args.includes("--log-file"));
  const log = args[args.indexOf("--log-file") + 1];
  const time = "1212 11:05:20.085687     347 ";
  const refresh = `I${time}experiment_manager.go:82] Experiments refreshed after login\n`;
  if (requestedId && script.missingResume) {
    if (script.truncateResume) writeFileSync(transcriptPath, "{private-message");
    appendFileSync(log, `W${time}projectresolve.go:70] Conversation ${requestedId} not found, ignoring --conversation flag\n` + refresh);
    await sleep(90_000);
  }
  if (script.early) hook("SessionStart");
  appendFileSync(log, ["Auto mode", `I${time}experiment_manager.go:80] Refreshing experiments`,
    `W${time}experiment_manager.go:82] Experiments refreshed after login`, `I${time}other.go:82] Experiments refreshed after login`,
    `I${time}experiment_manager.go:82] output: Experiments refreshed after login`, "Experiments refreshed after login", ""].join("\n"));
  if (script.refreshFailure) appendFileSync(log, `E${time}experiment_manager.go:81] Failed to refresh experiments: secret\n` + refresh);
  if (script.gate) {
    row({ type: "UI_READY" });
    while (!existsSync(script.gate)) await sleep(10);
  }
  appendFileSync(log, refresh.repeat(2));
  const file = join(process.env.KNIT_FAKE_REX, process.env.REX_BLOCK);
  while (!existsSync(file)) await sleep(10);
  first = readFileSync(file, "utf8");
  if (script.hang || script.lost) await sleep(90_000);
}
const unconfirmed = requestedId ? script.beforeResumeHook : script.beforeStartHook;
if (unconfirmed) {
  row(unconfirmed === "silent" ? { type: "SILENT" } : { type: "USER_INPUT", content: "private-message" });
  const log = args.indexOf("--log-file");
  if (log >= 0) {
    const created = `I1212 11:05:20.085687     347 server.go:1373] Created conversation ${conversationId} (backend=BACKEND_TYPE_UNSPECIFIED)`;
    const streaming = `I1212 11:05:20.086725     347 conversation_manager.go:1788] Streaming conversation ${conversationId}`;
    const forwarded = `I1212 11:05:26.511268     347 conversation_manager.go:1500] Forwarding user message to conversation ${conversationId} (items=1, media=0)`;
    if (script.concurrentId) {
      const other = join(brain, script.concurrentId, ".system_generated/logs");
      mkdirSync(other, { recursive: true });
      const db = new (process.getBuiltinModule("node:sqlite").DatabaseSync)(join(conversations, script.concurrentId + ".db"));
      db.close();
      writeFileSync(join(other, "transcript_full.jsonl"), JSON.stringify({ type: "PLANNER_RESPONSE", state: "DONE", model: "other", input_tokens: 999 }) + "\n");
    }
    const events = [!requestedId && !script.noCreate && created, streaming, !script.noForward && forwarded].filter(Boolean);
    if (unconfirmed !== "silent") appendFileSync(args[log + 1], script.attemptLog ?? [...events, script.logNoise ?? ""].join("\n"));
  }
  if (typeof unconfirmed === "object") row({ source: "MODEL", type: "PLANNER_RESPONSE", state: "DONE", ...unconfirmed });
  if (script.timeout) await sleep(90_000);
  process.kill(process.pid, "SIGTERM");
}
if (requestedId && script.resumeFailure) {
  if (script.confirmResume === "hook") hook("SessionStart");
  if (script.confirmResume === "event") console.log(JSON.stringify({ event: "init", conversation_id: requestedId }));
  // agy 1.5.22 的启动错误直接写到 stdout，未恢复时不会先发 SessionStart 或 init。
  writeFileSync(1, `${JSON.stringify({ event: "result", result: {
    conversation_id: requestedId, status: "ERROR", response: "", error: `conversation "${requestedId}" not found`,
    duration_seconds: 0.00007, usage: {}, finished_reason: "error", ...script.resumeFailure,
  } })}\n`);
  process.exit(1);
}
hook(script.preInvocation || script.early ? "PreInvocation" : "SessionStart", script.pathFromTool ? { transcriptPath: null } : {});
if (script.pauseAfterStart) {
  if (script.usage) row({ type: "PLANNER_RESPONSE", state: "DONE", ...script.usage });
  await sleep(60_000);
}

function tools() {
  if (!script.tools) return;
  const checks = script.tools.map((spec) => {
    const result = hook("PreToolUse", { toolCall: { name: spec.name, args: spec.args } });
    if (result.decision === "deny") {
      row({ type: "TOOL", status: "ERROR", error: { message: result.reason } });
      return { decision: result.decision };
    }
    if (spec.name === "run_command") {
      row({ type: "APPROVAL", result });
      assert.match(result.overwrite.CommandLine, /^KNIT_AGY_REQUEST=[a-f0-9-]+ \/private\/tmp\/knit-agy-exec-[\w-]+\/run-command$/);
      if (spec.decline) {
        row({ type: "TOOL", status: "ERROR", error: { message: "User declined the tool call" } });
        return { decision: result.decision, declined: true };
      }
      if (spec.background) {
        const [assignment, entry] = result.overwrite.CommandLine.split(" ");
        const client = spawn(entry, [], { env: { ...process.env, KNIT_AGY_REQUEST: assignment.split("=")[1] }, stdio: "ignore" });
        return { decision: result.decision, pid: client.pid };
      }
      const command = spawnSync("/bin/sh", ["-c", result.overwrite.CommandLine], { encoding: "utf8", timeout: spec.timeoutMs ?? 7000 });
      return { decision: result.decision, stdout: command.stdout, stderr: command.stderr, code: command.status };
    }
    try {
      if (spec.name === "find_by_name" || spec.name === "grep_search") {
        const search = spec.name === "find_by_name"
          ? spawnSync("/usr/bin/find", ["-L", spec.args.SearchDirectory, "-type", "f", "-name", spec.args.Pattern], { encoding: "utf8" })
          : spawnSync("/usr/bin/grep", ["-RFl", "--", spec.args.Query, spec.args.SearchPath], { encoding: "utf8" });
        return { decision: result.decision, files: search.stdout.trim().split("\n").filter(Boolean) };
      }
      if (spec.name === "edit_file") {
        const { Path, Target, Replacement } = spec.args;
        writeFileSync(Path, readFileSync(Path, "utf8").replace(Target, Replacement));
      }
      if (spec.name === "write_to_file") writeFileSync(spec.args.TargetFile, "native\n");
      return { decision: result.decision, text: spec.name === "view_file" ? readFileSync(spec.args.AbsolutePath, "utf8") : null };
    } catch (error) {
      return { decision: result.decision, error: error.code };
    }
  });
  row({ type: "TOOL_CHECKS", checks });
}

const emit = (event) => console.log(JSON.stringify(event));
const submit = 'KNIT_AGY_SUBMIT\n审查完成\n```json\n{"verdict":"pass"}\n```';
const turn = (message) => row({ type: "USER_INPUT", content: message });
const stop = (response, executionNum) => {
  row({ source: "MODEL", type: "PLANNER_RESPONSE", content: response, ...(script.usage && { model: "test-model", ...script.usage }) });
  return hook("Stop", { fullyIdle: true, executionNum, terminationReason: "NO_TOOL_CALL" });
};
if (interactive) {
  turn(first);
  tools();
  if (script.exit) process.exit(0);
  if (script.wait) {
    assert.deepEqual(stop(script.unmarked ? "请提供测试输入" : "KNIT_AGY_WAITING\n请提供测试输入", 0), {});
    while (!existsSync(script.wait)) await sleep(30);
    turn("追加输入：继续审查");
  }
  if (script.executionError) {
    hook("Stop", { fullyIdle: true, executionNum: 1, terminationReason: "ERROR", error: script.executionError });
    process.exit(0);
  }
  if (script.limit) {
    hook("Stop", { fullyIdle: true, executionNum: 1, terminationReason: "max_steps_exceeded" });
    process.exit(0);
  }
  const reply = stop(script.responses?.[0] ?? (script.retry ? "KNIT_AGY_SUBMIT\n缺少结论" : submit), 1);
  if (script.retry) {
    assert.equal(reply.decision, "continue");
    turn(reply.reason);
    stop(script.invalidAgain ? "KNIT_AGY_SUBMIT\n仍缺少结论" : submit, 2);
  }
  process.exit(0);
}

emit({ event: "init", conversation_id: conversationId, init: { cwd, tools: [] } });
const messages = [];
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line).message.content;
  messages.push(message);
  turn(message);
  if (script.streamStep) emit({ event: "step_update", conversation_id: conversationId, step_update: {
    conversation_id: conversationId, step_index: 1, step_type: "agent_response", text_delta: "private-message", state: "RUNNING",
  } });
  if (script.wait) while (!existsSync(script.wait)) await sleep(30);
  if (messages.length === 1) tools();
  if (script.long) {
    const result = hook("PreToolUse", { toolCall: { name: "run_command", args: { Cwd: cwd, CommandLine: script.long } } });
    spawnSync("/bin/sh", ["-c", result.overwrite.CommandLine]);
  }
  if (script.denied) emit({ event: "step_update", step_update: {
    conversation_id: conversationId, step_index: 2, state: "ERROR", step_type: "tool", tool_name: "write_file",
    tool_info: { name: "write_file", error: { type: "TOOL_ERROR", message: "Matches user-configured deny rule" } },
  } });
  const usage = script.resultsUsage?.[messages.length - 1] ?? script.usage;
  emit({ event: "result", result: {
    conversation_id: conversationId, status: "SUCCESS", ...(usage && { model: "test-model", usage }),
    response: script.responses?.[messages.length - 1] ?? (script.denied ? "必要的工具操作被拒绝" :
      script.retry && (messages.length === 1 || script.invalidAgain) ? "KNIT_AGY_SUBMIT\n缺少结论" : submit),
    ...(script.denied ? { error: "Tool permission denied", denied_actions: [{ action: "write_file", display_name: "Edit" }] } : {}),
    ...(script.executionError && { status: "ERROR", num_turns: 1, finished_reason: "error", error: script.executionError }),
  } });
}
