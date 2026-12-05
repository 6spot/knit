import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { checkSchema } from "../contracts/primitives.js";
import { RUN_FILES, ModelUsageSchema, type RunUsage, type TaskRun } from "../contracts/task.js";
import { atomicWrite } from "../infrastructure/fs.js";
import { parseJson } from "./project-config.js";

type Row = Record<string, unknown>;
const cursorFile = "usage-start.json";

/** 原生续聊会在同一份转录后继续写。取消时由另一个进程结算，也需要这个起点。 */
export function rememberUsageStart(dir: string, file: string, offset?: number): void {
  try {
    const start = offset ?? statSync(file).size;
    atomicWrite({ path: join(dir, cursorFile), data: Buffer.from(JSON.stringify({ file: resolve(file), start })) });
  } catch { /* 用量文件缺失或不可读时仍可执行任务。 */ }
}

export function collectRunUsage(root: string, dir: string, run: TaskRun, sessionFile: string | null, model?: string | null): RunUsage[] {
  try {
    const piSession = join(dir, "session");
    const stream = join(piSession, "agy.jsonl");
    const resumed = existsSync(join(dir, RUN_FILES.resumeIdFile));
    if (run.agent === "antigravity" && existsSync(stream)) {
      const usage = streamUsage(rows(readFileSync(stream)), resumed, model);
      if (usage.length) return usage;
    }
    const file = sessionFile ? resolve(root, sessionFile) : undefined;
    const local = !file && run.agent === "pi" && existsSync(piSession) ? readdirSync(piSession).find((item) => item.endsWith(".jsonl")) : undefined;
    const path = file ?? (local && join(piSession, local));
    if (!path || path === stream) return [];
    const data = readFileSync(path);
    const cursor = existsSync(join(dir, cursorFile)) ? object(parseJson(readFileSync(join(dir, cursorFile), "utf8"))) : undefined;
    const start = cursor?.file === path && typeof cursor.start === "number" && Number.isSafeInteger(cursor.start) &&
      cursor.start >= 0 && cursor.start <= data.length ? cursor.start : undefined;
    // 旧运行或缺失 SessionStart 的续聊仍可用原生日志时间定位。新建的 Pi 回退会话有自己的文件。
    const shared = resumed && (run.agent === "antigravity" || resolve(root, readFileSync(join(dir, RUN_FILES.resumeIdFile), "utf8")) === path);
    const entries = rows(data.subarray(start ?? 0)).filter((row) => start !== undefined || !shared ||
      Date.parse(String(row.timestamp ?? row.created_at)) >= Date.parse(run.startedAt));
    return groupUsage(entries.flatMap((row) => run.agent === "pi" ? piUsage(row) :
      row.type === "PLANNER_RESPONSE" ? agyUsage(row, name(row.model) ?? model) : []));
  } catch { return []; }
}

function rows(data: Buffer): Row[] {
  return data.toString("utf8").split("\n").filter(Boolean).map((line) => object(parseJson(line))).filter((row) => row !== undefined);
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
type ConversationUsage = { steps: Map<number, StreamCount>; result?: StreamCount };

/** 每个 result 汇总此前的步骤。若取消发生在两次回执之间，还需计入后续已完成的步骤。 */
function streamUsage(entries: Row[], resumed: boolean, configured?: string | null): RunUsage[] {
  const conversations = new Map<string, ConversationUsage>();
  const stream: { conversation: string; model?: string } = { conversation: "" };
  entries.forEach((event, at) => {
    const payload = object(event.result) ?? object(event.step_update) ?? object(event.init) ?? event;
    stream.conversation = name(payload.conversation_id) ?? name(event.conversation_id) ?? stream.conversation;
    if (event.event === "init") stream.model = name(payload.model) ?? name(event.model);
    const [group] = agyUsage(object(payload.usage), name(payload.model) ?? name(event.model) ?? stream.model);
    if (!group) return;
    const conversation: ConversationUsage = conversations.get(stream.conversation) ?? { steps: new Map() };
    conversations.set(stream.conversation, conversation);
    if (event.event === "result") conversation.result = { at, group };
    if (event.event === "step_update" && payload.state === "DONE" && typeof payload.step_index === "number") {
      const first = conversation.steps.get(payload.step_index)?.at ?? at;
      conversation.steps.set(payload.step_index, { at: first, group });
    }
  });
  return groupUsage([...conversations.values()].flatMap(({ steps, result }) => {
    const latest = result?.group;
    const records = [...steps.values()];
    const models = new Set(records.map(({ group }) => group.model).filter((model) => model !== "default"));
    if (latest && latest.model !== "default") models.add(latest.model);
    const model = latest && latest.model !== "default" ? latest.model : models.size === 1 ? [...models][0] : configured;
    const attributed = (group: RunUsage) => group.model === "default" && model ? { ...group, model } : group;
    if (result && (!steps.size || (!resumed && models.size <= 1))) {
      return [attributed(result.group), ...records.filter((step) => step.at > result.at).map(({ group }) => attributed(group))];
    }
    return records.map(({ group }) => attributed(group));
  }));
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
