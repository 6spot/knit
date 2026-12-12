import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { checkSchema, parseJson } from "../contracts/primitives.js";
import { RUN_FILES, ModelUsageSchema, type RunUsage, type TaskRun } from "../contracts/task.js";
import { logWorkerError } from "./run-files.js";
import { atomicWrite } from "../infrastructure/fs.js";
import { resolveWithMissingTail } from "../infrastructure/paths.js";

type Row = Record<string, unknown>;
const rangesFile = "usage-ranges.json";
type Range = { file: string; start: number; end?: number; conversation?: string };

function transcriptPath(file: string): string {
  return resolveWithMissingTail(file) ?? resolve(file);
}

function ranges(dir: string): Range[] {
  const path = join(dir, rangesFile);
  if (!existsSync(path)) return [];
  const data = parseJson(readFileSync(path, "utf8"));
  if (!Array.isArray(data)) {
    logWorkerError(dir, "用量区间损坏，已跳过");
    return [];
  }
  return data.filter((item: unknown): item is Range => {
    const row = object(item);
    const valid = row && name(row.file) && typeof row.start === "number" && Number.isSafeInteger(row.start) && row.start >= 0 &&
      (row.conversation === undefined || name(row.conversation)) &&
      (row.end === undefined || (typeof row.end === "number" && Number.isSafeInteger(row.end) && row.end >= row.start));
    if (!valid) logWorkerError(dir, "用量区间损坏，已跳过");
    return Boolean(valid);
  }).map((range: Range) => ({ ...range, file: transcriptPath(range.file) }));
}

export function openUsageRange(dir: string, conversation: string) {
  try {
    const current = ranges(dir).at(-1);
    if (current?.conversation === conversation && current.end === undefined) return current;
  } catch { logWorkerError(dir, "无法读取续聊用量起点"); }
  return undefined;
}

/** 切换转录时一次发布前一个终点和新起点，取消进程也能读到完整边界。 */
export function closeUsage(dir: string, next?: Range): void {
  try {
    const list = ranges(dir);
    const current = list.at(-1);
    if (current && current.end === undefined) {
      if (current.file === next?.file) return;
      try {
        const end = statSync(current.file).size;
        if (end < current.start) logWorkerError(dir, "用量转录截断，已跳过该区间");
        current.end = Math.max(current.start, end);
      } catch {
        current.end = current.start;
        logWorkerError(dir, "无法读取用量终点，已跳过该区间");
      }
    } else if (!next) return;
    if (next) list.push(next);
    atomicWrite({ path: join(dir, rangesFile), data: Buffer.from(JSON.stringify(list)) });
  } catch { logWorkerError(dir, "无法保存用量区间"); }
}

export function rememberUsageStart(dir: string, file: string, offset?: number, conversation?: string): void {
  try {
    const start = offset ?? statSync(file).size;
    closeUsage(dir, { file: transcriptPath(file), start, conversation });
  } catch { logWorkerError(dir, "无法读取续聊用量起点"); }
}

export function collectRunUsage(root: string, dir: string, run: TaskRun, sessionFile: string | null, model?: string | null): RunUsage[] {
  const local = join(dir, "session");
  const stream = transcriptPath(join(local, "agy.jsonl"));
  const resume = join(dir, RUN_FILES.resumeIdFile);
  const sources: Range[] = [];
  let resumed: string | undefined;
  try {
    sources.push(...ranges(dir));
    if (existsSync(resume)) resumed = readFileSync(resume, "utf8").trim();
    let path = sessionFile ? transcriptPath(resolve(root, sessionFile)) : undefined;
    if (!path && run.agent === "pi" && existsSync(local)) {
      const fresh = new Set(readdirSync(local).filter((item) => item.endsWith(".jsonl")).map((item) => transcriptPath(join(local, item))));
      if (fresh.size > 1) logWorkerError(dir, "无法确认本轮 Pi 用量来源");
      else [path] = fresh;
    }
    if (path && path !== stream && !sources.some((source) => source.file === path)) {
      if (resumed && (run.agent === "antigravity" || transcriptPath(resolve(root, resumed)) === path)) {
        logWorkerError(dir, "缺少续聊用量起点，已跳过未确认的转录");
      } else sources.push({ file: path, start: 0 });
    }
  } catch { logWorkerError(dir, "无法读取用量来源"); }

  const records: RunUsage[] = [];
  const native: Row[] = [];
  const ends = new Map<string, number>();
  for (const { file, start, end, conversation } of sources.sort((a, b) => a.start - b.start)) {
    const from = Math.max(start, ends.get(file) ?? 0);
    if (end !== undefined && end <= from) continue;
    try {
      const data = readFileSync(file);
      if ((end ?? start) > data.length) logWorkerError(dir, "用量转录截断，部分区间缺失");
      ends.set(file, Math.max(from, end ?? data.length));
      if (from >= data.length) continue;
      const entries = rows(dir, data.subarray(from, end));
      if (run.agent === "pi") records.push(...entries.flatMap(piUsage));
      else for (const row of entries) {
        if (row.type !== "PLANNER_RESPONSE") continue;
        if (conversation && name(row.conversation_id) && row.conversation_id !== conversation) {
          logWorkerError(dir, "用量转录的对话不匹配，已跳过");
          continue;
        }
        native.push({ conversation_id: conversation, ...row });
      }
    } catch { logWorkerError(dir, "无法读取用量转录，已跳过该区间"); }
  }
  if (run.agent === "antigravity") {
    let events: Row[] = [];
    try {
      if (existsSync(stream)) events = rows(dir, readFileSync(stream));
    } catch { logWorkerError(dir, "无法读取后台用量日志"); }
    records.push(...agyRecords(dir, events, native, resumed, model));
  }
  return groupUsage(records);
}

function rows(dir: string, data: Buffer): Row[] {
  const lines = data.toString("utf8").split("\n").filter(Boolean);
  const entries = lines.map((line) => object(parseJson(line))).filter((row) => row !== undefined);
  if (entries.length < lines.length) logWorkerError(dir, "用量来源含损坏的记录，已跳过");
  return entries;
}

function object(value: unknown): Row | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) && !(value instanceof Error) ? value as Row : undefined;
}

function name(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function piUsage(row: Row): RunUsage[] {
  const message = object(row.message);
  const source = row.type === "message" ? message : row;
  if (!source || !checkSchema(ModelUsageSchema, source.usage)) return [];
  const summary = row.type === "compaction" || row.type === "branch_summary" || (row.type === "message" && source.role === "toolResult");
  if (summary) return [{ provider: "Tools", model: "summaries", usage: source.usage }];
  if (row.type !== "usage" && !(row.type === "message" && source.role === "assistant")) return [];
  const provider = name(source.provider);
  const model = (row.type === "message" && name(source.responseModel)) || name(source.model);
  return provider && model ? [{ provider, model, usage: source.usage }] : [];
}

type StreamCount = { at: number; group: RunUsage };
type ConversationUsage = { steps: Map<number, StreamCount>; result?: StreamCount; native: Map<number, RunUsage> };

/** 每个 result 汇总此前的步骤。若取消发生在两次回执之间，还需计入后续已完成的步骤。 */
function agyRecords(dir: string, entries: Row[], native: Row[], resumed?: string, configured?: string | null): RunUsage[] {
  const conversations = new Map<string, ConversationUsage>();
  const stream: { conversation: string; model?: string } = { conversation: "" };
  entries.forEach((event, at) => {
    const payload = object(event.result) ?? object(event.step_update) ?? object(event.init) ?? event;
    stream.conversation = name(payload.conversation_id) ?? name(event.conversation_id) ?? stream.conversation;
    if (event.event === "init") stream.model = name(payload.model) ?? name(event.model);
    const [group] = agyUsage(object(payload.usage), name(payload.model) ?? name(event.model) ?? stream.model);
    if (!group) return;
    const conversation: ConversationUsage = conversations.get(stream.conversation) ?? { steps: new Map(), native: new Map() };
    conversations.set(stream.conversation, conversation);
    if (event.event === "result") conversation.result = { at, group };
    if (event.event === "step_update" && payload.state === "DONE" && typeof payload.step_index === "number") {
      const first = conversation.steps.get(payload.step_index)?.at ?? at;
      conversation.steps.set(payload.step_index, { at: first, group });
    }
  });
  native.forEach((row, index) => {
    const [group] = agyUsage(row, name(row.model));
    if (!group) return;
    const id = name(row.conversation_id) ?? "";
    const conversation: ConversationUsage = conversations.get(id) ?? { steps: new Map(), native: new Map() };
    if (typeof row.step_index !== "number" && conversation.steps.size) {
      logWorkerError(dir, "原生用量缺少步骤号，无法与后台步骤核对，已保留后台步骤");
      return;
    }
    conversation.native.set(typeof row.step_index === "number" ? row.step_index : -index - 1, group);
    conversations.set(id, conversation);
  });
  return [...conversations].flatMap(([id, { steps, result, native }]) => {
    const records = [...steps].map(([index, step]) => {
      const original = native.get(index);
      native.delete(index);
      return original && step.group.model === "default" ? { ...step, group: original } : step;
    });
    const extra = [...native.values()];
    const groups = [...records.map(({ group }) => group), ...extra];
    const models = new Set(groups.map(({ model }) => model).filter((model) => model !== "default"));
    if (result && result.group.model !== "default") models.add(result.group.model);
    const model = models.size === 1 ? [...models][0] : configured;
    const attributed = (group: RunUsage) => group.model === "default" && model ? { ...group, model } : group;
    // 续聊的累计回执可能包含历史。跨模型也要保留各步骤的实际归属。
    if (!result || (groups.length && (id === resumed || models.size > 1))) return groups.map(attributed);
    const after = records.filter((step) => step.at > result.at).map(({ group }) => group);
    const covered = records.filter((step) => step.at <= result.at).reduce((sum, step) => sum + step.group.usage.totalTokens, 0);
    if (covered === result.group.usage.totalTokens) return [result.group, ...after, ...extra].map(attributed);
    if (extra.length && covered + extra.reduce((sum, group) => sum + group.usage.totalTokens, 0) >= result.group.usage.totalTokens) {
      return groups.map(attributed);
    }
    return [result.group, ...after].map(attributed);
  });
}

function agyUsage(source: Row | undefined, model?: string | null): RunUsage[] {
  if (!source) return [];
  const counts = [source.input_tokens, source.output_tokens, source.cache_read_tokens, source.thinking_tokens, source.total_tokens];
  if (counts.some((value) => value !== undefined && !(typeof value === "number" && Number.isSafeInteger(value) && value >= 0))) return [];
  if (!counts.some((value) => typeof value === "number" && value > 0)) return [];
  const input = Number(source.input_tokens ?? 0);
  const cacheRead = Number(source.cache_read_tokens ?? 0);
  const reasoning = Number(source.thinking_tokens ?? 0);
  // 1.5.22 的输入与缓存分别报告，output 已含 thinking。原生窗格转录可能省略 total。
  const output = Number(source.output_tokens ?? Math.max(reasoning, Number(source.total_tokens ?? 0) - input));
  return [{ provider: "antigravity", model: model ?? "default", usage: {
    input, output, cacheRead, cacheWrite: 0, totalTokens: input + output + cacheRead,
    ...(source.thinking_tokens !== undefined && { reasoning }),
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  } }];
}

function groupUsage(records: RunUsage[]): RunUsage[] {
  const groups = new Map<string, RunUsage>();
  records.forEach((record) => {
    const key = JSON.stringify([record.provider, record.model]);
    const group = groups.get(key);
    if (!group) {
      groups.set(key, record);
      return;
    }
    const usage = group.usage;
    const incoming = record.usage;
    for (const field of ["input", "output", "cacheRead", "cacheWrite", "totalTokens"] as const) usage[field] += incoming[field];
    for (const field of ["reasoning", "imageOutput", "cacheWrite1h"] as const) {
      if (incoming[field] !== undefined) usage[field] = (usage[field] ?? 0) + incoming[field];
    }
    for (const field of ["input", "output", "cacheRead", "cacheWrite", "total"] as const) usage.cost[field] += incoming.cost[field];
    if (usage.cost.totalFromProvider !== undefined || incoming.cost.totalFromProvider !== undefined) {
      usage.cost.totalFromProvider = usage.cost.totalFromProvider === true && incoming.cost.totalFromProvider === true;
    }
  });
  return [...groups.values()].filter(({ usage }) => usage.input + usage.output + usage.cacheRead + usage.cacheWrite + usage.totalTokens > 0 || usage.cost.total > 0);
}
