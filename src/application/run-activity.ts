import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync, rmSync } from "node:fs";
import { join } from "node:path";
import { atomicWrite } from "../infrastructure/fs.js";

const labels = { start: "启动执行", input: "用户输入", model: "模型响应", tool: "工具调用", result: "工具结果" };
const attemptId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
type Progress = keyof typeof labels;
interface Activity {
  since: number;
  last: Progress;
  serviceError?: { since: number; status: number };
  command?: boolean;
}

/** 同一执行可以先后尝试窗格、后台和新会话。旧客户端只写自己的文件，不能改当前指针。 */
export async function observeAttempt<T>(dir: string, execute: (attempt: string) => Promise<T>): Promise<T> {
  const attempt = randomUUID();
  const pointer = join(dir, "current-attempt");
  try {
    atomicWrite({ path: pointer, data: Buffer.from(attempt), createParents: false });
  } catch { /* 观察不可用时仍按原流程执行。 */ }
  try {
    return await execute(attempt);
  } finally {
    try { rmSync(pointer, { force: true }); } catch { /* 结束后桥接会按执行记录排除该成员。 */ }
  }
}

export function activityRecorder(dir: string, attempt?: string) {
  let state: Activity = { since: Date.now(), last: "start" };
  const publish = (next: Activity) => {
    if (!attempt || !attemptId.test(attempt)) return;
    try {
      atomicWrite({ path: join(dir, `activity-${attempt}.json`), data: Buffer.from(JSON.stringify(next)), createParents: false });
      state = next;
    } catch { /* 诊断写入失败不能打断执行。 */ }
  };
  publish(state);
  return {
    progress(last: Progress) {
      const since = Date.now();
      if (state.last === last && !state.serviceError && since - state.since < 1000) return;
      publish({ last, since, command: state.command });
    },
    serviceError(status: number) {
      if (!state.serviceError) publish({ ...state, serviceError: { since: Date.now(), status } });
    },
    command(active: boolean) {
      if (!!state.command !== active) publish({ command: active, since: Date.now(), last: active ? "tool" : "result" });
    },
  };
}

// 运行目录只需读取两个很小的普通文件。异常文件和管道不能阻塞 Pi 的事件循环。
function readFact(path: string) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024) return;
    const data = Buffer.alloc(stat.size);
    if (readSync(fd, data) === data.length) return data.toString("utf8");
  } finally { closeSync(fd); }
}

export function readActivity(dir: string, now = Date.now()) {
  const attempt = readFact(join(dir, "current-attempt"));
  if (!attempt || !attemptId.test(attempt)) return;
  const text = readFact(join(dir, `activity-${attempt}.json`));
  if (!text) return;
  const activity = JSON.parse(text) as Activity;
  if (!Number.isFinite(activity?.since) || typeof activity.last !== "string" || !Object.hasOwn(labels, activity.last)) return;
  const { since, serviceError, command, last } = activity;
  const seconds = Math.floor((now - since) / 1000);
  const reason = serviceError && Number.isFinite(serviceError.since) && serviceError.since >= since &&
      Number.isInteger(serviceError.status) && serviceError.status >= 400 && serviceError.status < 600
    ? now - serviceError.since >= 30_000 && `Antigravity 执行请求发生服务错误（HTTP ${serviceError.status}），30 秒内未观察到恢复。`
    : !command && seconds >= 600 && `已连续 ${seconds} 秒未观察到有效进展，最后观测到${labels[last]}。`;
  return { segment: `${attempt}/${since}/${last}`, reason };
}
