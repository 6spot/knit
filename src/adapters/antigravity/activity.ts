import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { activityRecorder } from "../../application/run-activity.js";
import { object, type AgyObject } from "./protocol.js";

// 只处理追加的完整行。丢弃超长行，在截断或换文件后停用该来源。
function tail(file: string, offset: number, consume: (line: string) => void) {
  let inode: number | undefined;
  let partial = Buffer.alloc(0);
  let skipping = false;
  let skippingFile = false;
  return () => {
    if (skippingFile) return;
    try {
      if (realpathSync.native(file) !== file) return;
      const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.nlink !== 1) return;
        inode ??= stat.ino;
        if (inode !== stat.ino || stat.size < offset) {
          skippingFile = true;
          return;
        }
        if (stat.size === offset) return;
        const buffer = Buffer.alloc(Math.min(stat.size - offset, 1024 * 1024));
        const count = readSync(fd, buffer, 0, buffer.length, offset);
        offset += count;
        const bytes = Buffer.concat([partial, buffer.subarray(0, count)]);
        let start = 0;
        for (let end = bytes.indexOf(10); end !== -1; end = bytes.indexOf(10, start)) {
          if (!skipping && end - start <= 1024 * 1024) consume(bytes.toString("utf8", start, end).trimEnd());
          skipping = false;
          start = end + 1;
        }
        skipping ||= bytes.length - start > 1024 * 1024;
        partial = skipping || start === bytes.length ? Buffer.alloc(0) : bytes.subarray(start);
      } finally { closeSync(fd); }
    } catch { /* 日志或转录可能尚未创建。 */ }
  };
}

export function startupLog(temp: string, resumeId?: string) {
  let result: "ready" | "failed" | "missing" | undefined;
  const read = tail(join(temp, "cli.log"), 0, (line) => {
    const event = /^([IWE])\d{4} \d{2}:\d{2}:\d{2}\.\d{6} +\d+ (\w+\.go):\d+\] (.+)$/.exec(line);
    if (!event) return;
    const [, level, source, message] = event;
    if (result !== "failed" && resumeId && source === "projectresolve.go" && level === "W" &&
        message === `Conversation ${resumeId} not found, ignoring --conversation flag`) {
      result = "missing";
    }
    if (result || source !== "experiment_manager.go") return;
    if (level === "I" && message === "Experiments refreshed after login") result = "ready";
    if (level !== "I" && message?.startsWith("Failed to refresh experiments: ")) result = "failed";
  });
  return () => {
    read();
    return result;
  };
}

export class AgyActivity {
  readonly record;
  private transcript?: () => void;
  private log?: () => void;
  private lastTool?: number;

  constructor(dir: string, attempt?: string) {
    this.record = activityRecorder(dir, attempt);
  }

  dedicatedLog(temp: string) {
    this.log = tail(join(temp, "cli.log"), 0, (line) => {
      if (/^E\d{4} \d{2}:\d{2}:\d{2}\.\d{6} +\d+ \w+\.go:\d+\] (?:agent executor error: )?generating and executing: transport error \(InvalidArgument, HTTP 400\): User location is not supported for the API use\.: FAILED_PRECONDITION$/.test(line)) {
        this.record.regionBlocked();
      }
    });
  }

  conversation(file: string, offset: number, id: string) {
    this.transcript ??= tail(file, offset, (line) => {
      const row = object(line);
      if (!row || row.conversation_id !== undefined && row.conversation_id !== id) return;
      if (row.type === "USER_INPUT") this.record.progress("input");
      if (row.type === "PLANNER_RESPONSE" && row.source === "MODEL") this.record.progress("model");
      if (row.type === "TOOL_CALL") this.record.progress("tool");
      if (row.type === "TOOL_RESULT" || row.type === "TOOL_ERROR" || row.type === "GENERIC" && row.source === "TOOL") this.record.progress("result");
    });
  }

  poll() {
    // 两个来源同一次读到阻断和新进展时，优先保留恢复证据。
    this.log?.();
    this.transcript?.();
  }

  step(step: AgyObject) {
    if (step.step_type === "agent_response" && [step.text_delta, step.text, step.content].some((s) => typeof s === "string" && s)) {
      this.record.progress("model");
    }
    if (step.step_type !== "tool") return;
    const done = step.state === "DONE" || step.state === "ERROR";
    if (!done && typeof step.step_index === "number") {
      if (step.step_index === this.lastTool) return;
      this.lastTool = step.step_index;
    }
    this.record.progress(done ? "result" : "tool");
  }
}
