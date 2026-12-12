import { type BigIntStats, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { sha256Text } from "../../contracts/primitives.js";
import type { RunUsage } from "../../contracts/task.js";
import { STANDARDS_DIR } from "../../domain/standards.js";
import type { RunMonitor, RunNotice } from "./bridge-monitor.js";
import { runKnit, selectedTask, type ToolResult } from "./bridge-tools.js";

interface ToolResultContent {
  content: { type: string; text?: string }[];
  structuredContent?: unknown;
}

interface NoticeComponent {
  render(width: number): readonly string[];
  invalidate(): void;
}

export interface Pi {
  registerMessageRenderer?(customType: RunNotice["customType"], renderer: (
    message: { content: string | { type: string; text?: string }[] }, options: { outputPad: number },
    theme: { fg(color: "customMessageLabel", text: string): string; bg(color: "customMessageBg", text: string): string },
  ) => NoticeComponent): void;
  registerTool<Params>(tool: {
    name: string;
    label: string;
    description: string;
    parameters: object;
    execute(toolCallId: string, params: Params, signal: unknown, onUpdate: unknown, ctx: Context): Promise<ToolResult>;
  }): void;
  /** 写一条扩展自己的会话记录，不进模型的上下文。 */
  appendEntry(customType: string, data: unknown): void;
  appendUsage?(record: RunUsage & { kind: "knit"; note: string }): void;
  on(event: "before_agent_start", handler: (event: TurnStart, ctx: Context) => Promise<{ message: ContextMessage } | undefined>): void;
  on(event: "turn_end", handler: (event: { toolResults: unknown[]; entries: unknown[]; context?: { contextMessages: VisibleMessage[] } }, ctx: Context) => Promise<{ entries: unknown[] } | undefined>): void;
  on(event: "context_with_system", handler: (event: { messages: VisibleMessage[] }, ctx: Context) => Promise<{ messages: VisibleMessage[] } | undefined>): void;
  on(event: "tool_call", handler: (event: { toolName: string; toolCallId: string; input: Record<string, unknown> }, ctx: Context) => Promise<{ block: true; reason: string } | undefined>): void;
  on(event: "tool_result", handler: (event: ToolResultContent & { toolName: string; toolCallId: string; isError: boolean }, ctx: Context) => ToolResultContent | undefined): void;
  on(event: "tool_execution_end", handler: (event: { toolCallId: string }) => void): void;
  on(event: "message_end", handler: (event: { message: VisibleMessage }) => void): void;
  on(event: "agent_settled", handler: (event: { aborted: boolean }, ctx: Context) => void): void;
  on(event: "session_compact", handler: (event: { reason: "manual" | "threshold" | "overflow" }, ctx: Context) => void): void;
  on(event: "session_shutdown", handler: (event: unknown, ctx: Context) => Promise<void>): void;
  sendMessage(message: RunNotice, options: { deliverAs: "steer"; triggerTurn: true }): void;
}

/** `sections` 是按名字存的几段系统提示，可以直接改；内容没变的段 Pi 不会重发。 */
interface TurnStart {
  systemPromptOptions?: { sections?: Record<string, string> };
}

export type WidgetFactory = (tui: { requestRender(): void }, theme: { fg?(color: "accent", text: string): string }) =>
  NoticeComponent & { dispose(): void };

export interface Context {
  ui?: { setWidget?(key: string, factory: WidgetFactory | undefined, options?: { placement: "aboveEditor" }): void };
  model?: { provider: string; id: string };
  thinkingLevel?: string;
  /** 当前分支上的全部会话记录，从最早到最新；压缩之前的也在。 */
  sessionManager: {
    getBranch(): SessionEntry[];
    getEntries?(): SessionEntry[];
    getSessionId(): string;
    buildSessionContext?(): { messages: VisibleMessage[] };
  };
}

interface SessionEntry {
  type: string;
  id: string;
  kind?: string;
  note?: string;
  provider?: string;
  model?: string;
  customType?: string;
  data?: unknown;
  details?: unknown;
}

const dynamicBlocks = ["status", "supplement", "pitfalls"] as const;
type BlockName = typeof dynamicBlocks[number];
type Blocks = Record<BlockName, string> & { discussion?: string };
type Digests = Partial<Record<BlockName, string>>;

interface BlockCache {
  unselected?: { fingerprint: string; blocks: Blocks };
}

interface VisibleMessage {
  role: string;
  timestamp?: number;
  sections?: Record<string, string | null>;
  customType?: string;
  details?: unknown;
}

interface ContextMessage {
  customType: "knit.context";
  display: false;
  content: string;
  details: { version: 1; digests: Digests };
}

const PROJECTION = "knit.compaction-context";

interface SavedProjection {
  afterSummary: number;
  message: ContextMessage & { role: "custom"; timestamp: number };
}

export type PiText = new (text: string, padX: number, padY: number, bg?: (line: string) => string) =>
  NoticeComponent & { setText(text: string): void };

export type LoadPiTui = (specifier: "@earendil-works/pi-tui") => Promise<{ Text: PiText }>;

export function registerContext(pi: Pi, root: string, monitor: RunMonitor) {
  const cache: BlockCache = {};
  const sessionBlocks = async (ctx: Context) => {
    const taskId = selectedTask(ctx);
    const wasWaiting = taskId !== null && monitor.isWaiting(taskId);
    const blocks = await readBlocks(root, taskId, cache);
    if (ctx.ui?.setWidget && taskId === selectedTask(ctx)) {
      monitor.observe(ctx.ui, wasWaiting ? null : taskId, blocks.status);
    }
    return blocks;
  };
  // 叶子之后出现新的压缩条目时，请求需重新核对。无需补块的检查只记在内存里。
  const checkedLeaf = new Map<string, string>();
  const markChecked = (ctx: Context) => {
    const leaf = ctx.sessionManager.getBranch().at(-1);
    if (leaf) checkedLeaf.set(ctx.sessionManager.getSessionId(), leaf.id);
  };
  pi.on("before_agent_start", async (event, ctx) => {
    const blocks = await sessionBlocks(ctx);
    const visible = visibleMessages(ctx);
    const sections = event.systemPromptOptions?.sections;
    if (sections) {
      // Pi 每轮重建 sections。历史 system 消息保存的是 Pi 已包裹的 XML 段。
      const discussion = blocks.discussion ?? visible.findLast((m) => m.role === "system" && m.sections?.knit !== undefined)
        ?.sections?.knit?.replace(/^<knit>\n([\s\S]*)\n<\/knit>$/, "$1");
      if (discussion !== undefined) sections.knit = discussion;
    }
    const message = contextDelta(blocks, withSavedProjection(ctx, visible));
    markChecked(ctx);
    if (message) return { message };
  });

  pi.on("turn_end", async (event, ctx) => {
    if (!event.toolResults.length) return;
    const visible = event.context?.contextMessages ?? visibleMessages(ctx);
    const message = contextDelta(await sessionBlocks(ctx), withSavedProjection(ctx, visible));
    markChecked(ctx);
    if (message) return { entries: [...event.entries, { type: "custom_message", ...message }] };
  });

  pi.on("context_with_system", async ({ messages }, ctx) => {
    const summary = messages.findIndex((m) => m.role === "compactionSummary");
    if (summary < 0) return;
    const tail = compactionTail(ctx);
    if (!tail.length) return;
    const saved = savedProjection(tail);
    if (saved) return { messages: insertProjection(messages, summary, saved) };
    if (tail.some((entry) => entry.id === checkedLeaf.get(ctx.sessionManager.getSessionId()))) return;
    const message = contextDelta(await sessionBlocks(ctx), messages);
    if (!message) {
      markChecked(ctx);
      return;
    }
    const projection: SavedProjection = {
      afterSummary: messages.length - summary - 1,
      message: { ...message, role: "custom", timestamp: messages[summary]!.timestamp ?? 0 },
    };
    pi.appendEntry(PROJECTION, projection);
    return { messages: [...messages, projection.message] };
  });
}


async function readBlocks(root: string, taskId: string | null, cache: BlockCache): Promise<Blocks> {
  const fingerprint = taskId ? undefined : unselectedFingerprint(root);
  if (fingerprint !== undefined && cache.unselected?.fingerprint === fingerprint) return cache.unselected.blocks;
  if (!taskId) delete cache.unselected;
  const result = await runKnit(root, ["context", "--json", ...(taskId ? [taskId] : [])]);
  if (result.code !== 0) return { status: `Knit 上下文读不出来：\n${result.stderr.trimEnd()}`, supplement: "", pitfalls: "" };
  const blocks = parseBlocks(result.stdout);
  if (!blocks) return { status: "Knit 上下文读不出来：context --json 未返回有效的分块。", supplement: "", pitfalls: "" };
  if (taskId) return blocks;
  const unselected = { ...blocks, status: "没有选中 Knit 任务。用 knit_task 的 list 查看任务，use 选中。" };
  if (fingerprint !== undefined) cache.unselected = { fingerprint, blocks: unselected };
  return unselected;
}

function unselectedFingerprint(root: string): string | undefined {
  const dir = join(root, STANDARDS_DIR);
  try {
    const project = statSync(join(root, ".knit"), { bigint: true });
    const standards = statSync(dir, { bigint: true, throwIfNoEntry: false });
    if (!project.isDirectory() || (standards && !standards.isDirectory())) return;
    const entries = standards ? readdirSync(dir, { recursive: true, withFileTypes: true }) : [];
    const paths = entries.filter((entry) => entry.isDirectory() || (entry.isFile() && entry.name.endsWith(".md")))
      .map((entry) => relative(root, join(entry.parentPath, entry.name))).sort();
    return JSON.stringify([
      statFingerprint(".knit", project),
      statFingerprint(STANDARDS_DIR, standards),
      ...paths.map((path) => statFingerprint(path, statSync(join(root, path), { bigint: true }))),
    ]);
  } catch {
    // 指纹读不全时交给 CLI；本地 .knit 缺失时它还可能找到父项目。
    return;
  }
}

function statFingerprint(path: string, stat: BigIntStats | undefined) {
  return [path, stat ? `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}` : null];
}

function parseBlocks(stdout: string): Blocks | undefined {
  try {
    const blocks = JSON.parse(stdout);
    if (blocks && ["discussion", ...dynamicBlocks].every((name) => typeof blocks[name] === "string")) return blocks;
  } catch {
    return;
  }
}

function visibleMessages(ctx: Context): VisibleMessage[] {
  const manager = ctx.sessionManager;
  const projected = manager.buildSessionContext?.();
  if (projected) return projected.messages;
  const branch = manager.getBranch();
  return branch.slice(branch.findLastIndex((entry) => entry.type === "compaction") + 1)
    .filter((entry) => entry.type === "custom_message").map((entry) => ({ ...entry, role: "custom" }));
}

function compactionTail(ctx: Context) {
  const branch = ctx.sessionManager.getBranch();
  const compact = branch.findLastIndex((entry) => entry.type === "compaction");
  return compact < 0 ? [] : branch.slice(compact);
}

function savedProjection(tail: SessionEntry[]): SavedProjection | undefined {
  return tail.findLast((entry) => entry.type === "custom" && entry.customType === PROJECTION)?.data as SavedProjection | undefined;
}

function insertProjection(messages: VisibleMessage[], summary: number, saved: SavedProjection) {
  return messages.toSpliced(summary + 1 + saved.afterSummary, 0, saved.message);
}

function withSavedProjection(ctx: Context, messages: VisibleMessage[]) {
  const summary = messages.findIndex((m) => m.role === "compactionSummary");
  if (summary < 0) return messages;
  const saved = savedProjection(compactionTail(ctx));
  return saved ? insertProjection(messages, summary, saved) : messages;
}

function contextDelta(blocks: Blocks, messages: VisibleMessage[]): ContextMessage | undefined {
  const previous: Digests = {};
  for (const message of messages) {
    if (message.role !== "custom" || message.customType !== "knit.context") continue;
    const details = message.details as Partial<ContextMessage["details"]> | undefined;
    if (details?.version === 1) Object.assign(previous, details.digests);
  }
  // 只记录这条消息实际提供的块。压缩可能保留状态增量，同时移除含规范正文的消息。
  const digests: Digests = {};
  const content = dynamicBlocks.flatMap((name) => {
    const text = blocks[name];
    if (!text && !previous[name]) return [];
    const digest = sha256Text(text);
    if (digest === previous[name]) return [];
    digests[name] = digest;
    return [text || (name === "pitfalls" ? "此前注入的避坑条目已不再适用。" : "此前注入的环节补充规范已不再适用。")];
  });
  if (!content.length) return;
  return { customType: "knit.context", display: false, details: { version: 1, digests }, content: ["[Knit 上下文]", ...content].join("\n\n") };
}
