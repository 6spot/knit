import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import type { AgentResult } from "../../contracts/agent.js";
import { isRecord } from "../../contracts/primitives.js";

export type AgyObject = Record<string, unknown>;
export const SUBMIT = "KNIT_AGY_SUBMIT";
const WAITING = "KNIT_AGY_WAITING";
const BLOCKED = "KNIT_AGY_PERMISSION_BLOCKED";
export const TURN_INSTRUCTIONS = `完成任务时，回复第一行写 ${SUBMIT}，其余行是完整报告。需要用户输入才能继续时，第一行写 ${WAITING} 并说明需要什么。如果必要操作被拒绝，第一行写 ${BLOCKED} 并保留工具返回的原因。`;

export function object(value: unknown): AgyObject | null {
  if (typeof value === "string") {
    try { return object(JSON.parse(value)); } catch { return null; }
  }
  return isRecord(value) ? value : null;
}

export function protocolErrorText(value: unknown): string {
  const error = object(value);
  if (!error) return typeof value === "string" ? value : "";
  const code = typeof error.code === "string" || typeof error.code === "number" ? String(error.code) : "";
  const message = typeof error.message === "string" ? error.message : "";
  return [code, message].filter(Boolean).join(": ");
}

export function executionFailure(reason: string): AgentResult {
  return { report: null, failure: `Antigravity 执行出错：${reason}` };
}

function permissionError(message: string): boolean {
  return /permission|access denied|denied by|deny rule|user declined|not authorized|operation not permitted|权限|Knit：/i.test(message);
}

export function hasProtocolMarker(response: unknown): boolean {
  if (typeof response !== "string") return false;
  const marker = response.trim().split(/\r?\n/, 1)[0];
  return marker === SUBMIT || marker === WAITING || marker === BLOCKED;
}

export function resultOf(response: unknown, errors: readonly string[], denied: readonly unknown[]): AgentResult | null {
  const text = typeof response === "string" ? response.trim() : "";
  const marker = text.split(/\r?\n/, 1)[0];
  const denial = denied.length === 0 ? [] : [`denied_actions: ${JSON.stringify(denied)}`];
  if (marker === SUBMIT) return { report: text.slice(SUBMIT.length).trimStart(), failure: null };
  if (marker === WAITING) return null;
  if (marker === BLOCKED || errors.some(permissionError) || denial.length > 0) {
    const detail = [marker === BLOCKED ? text.slice(BLOCKED.length).trim() : "", ...errors, ...denial].filter(Boolean);
    return { report: null, failure: ["Antigravity 权限阻塞", detail.join("；")].filter(Boolean).join("：") };
  }
  return null;
}

export function transcriptRows(path: string, cursor: number, onTruncation: "restart" | "skip") {
  const fd = openSync(path, "r");
  try {
    const size = fstatSync(fd).size;
    const start = cursor <= size ? cursor : onTruncation === "restart" ? 0 : size;
    const buffer = Buffer.allocUnsafe(size - start);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length, start + length);
      if (count === 0) break;
      length += count;
    }
    const bytes = buffer.subarray(0, length);
    const lastLine = bytes.lastIndexOf(10) + 1;
    // 接受没有换行的完整末行；写到一半的 JSON 留到下一次 Stop。
    const end = lastLine === length || object(bytes.toString("utf8", lastLine)) ? length : lastLine;
    const rows = bytes.toString("utf8", 0, end).split("\n").filter(Boolean).map(object).filter((row) => row !== null);
    return { rows, cursor: start + end };
  } finally { closeSync(fd); }
}

export function transcriptTurn(path: string, offset: number) {
  const { rows, cursor } = transcriptRows(path, offset, "restart");
  const turn = rows.slice(rows.findLastIndex((row) => row.type === "USER_INPUT") + 1);
  return {
    cursor,
    response: turn.findLast((row) => row.source === "MODEL" && row.type === "PLANNER_RESPONSE" && typeof row.content === "string")?.content,
    errors: turn.filter((row) => row.status === "ERROR").map((row) => protocolErrorText(row.error) || protocolErrorText(row.content)).filter(Boolean),
    denied: turn.flatMap((row) => Array.isArray(row.denied_actions) ? row.denied_actions : []),
  };
}
