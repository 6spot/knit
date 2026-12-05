import { join } from "node:path";
import { sha256Text } from "../contracts/primitives.js";
import { atomicWrite, readWithVersion } from "../infrastructure/fs.js";
import { withFileLock } from "../infrastructure/process.js";
import type { DispatchMode } from "../contracts/host.js";
import { RUNTIME_DIR } from "../contracts/task.js";
import { isRecord } from "../contracts/primitives.js";
import { buildSessionContext, contextBlocks, readSelectedContext } from "./session-context.js";
import { readTask } from "./task-store.js";

export interface HostSession {
  host: string;
  sessionId: string;
}

const blockNames = ["discussion", "status", "supplement", "pitfalls", "guidance"] as const;
type BlockName = (typeof blockNames)[number];

interface SessionState {
  taskId: string | null;
  digests: Partial<Record<BlockName, string>>;
}

function withSession<T>(root: string, session: HostSession, action: (path: string) => T): T {
  const host = /^[a-z0-9_]{1,64}$/.test(session.host) ? session.host : `~${sha256Text(session.host)}`;
  const id = /^[a-z0-9_-]{1,120}$/.test(session.sessionId) ? session.sessionId : `~${sha256Text(session.sessionId)}`;
  const path = join(root, RUNTIME_DIR, "host-sessions", `${host}-${id}.json`);
  return withFileLock(`${path}.lock`, 5000, () => action(path), () => { throw new Error("会话状态正忙，请重试"); });
}

function saveState(path: string, state: SessionState) {
  atomicWrite({ path, data: Buffer.from(`${JSON.stringify(state)}\n`) });
}

function readState(path: string): SessionState {
  const file = readWithVersion(path);
  const empty: SessionState = { taskId: null, digests: {} };
  if (file === null) return empty;
  try {
    const state = JSON.parse(file.data.toString());
    return (state?.taskId === null || typeof state?.taskId === "string") && state.digests !== null &&
      isRecord(state.digests) ? state : empty;
  } catch {
    return empty;
  }
}

export function selectHostTask(root: string, session: HostSession, taskId: string | null):
  | { readonly kind: "selected"; readonly title: string | null }
  | { readonly kind: "refused"; readonly problems: readonly string[] } {
  const loaded = taskId === null ? null : readTask(root, taskId);
  if (loaded?.kind === "refused") return loaded;
  withSession(root, session, (path) => {
    const state = readState(path);
    if (state.taskId === taskId) return;
    saveState(path, { taskId, digests: { ...state.digests, status: undefined } });
  });
  return { kind: "selected", title: loaded?.task.document.frontmatter.title ?? null };
}

export function hostContext(root: string, session: HostSession, guidance?: string, dispatchMode?: DispatchMode): string | null {
  return withSession(root, session, (path) => {
    const state = readState(path);
    const blocks = sessionBlocks(root, state.taskId, guidance, dispatchMode);
    const digests = { ...state.digests };
    const changed = blockNames.filter((name) => {
      const text = blocks[name];
      if (text === undefined) return false;
      const digest = sha256Text(text);
      if (digest === digests[name]) return false;
      digests[name] = digest;
      return true;
    });
    if (changed.length === 0) return null;
    saveState(path, { taskId: state.taskId, digests });
    return blockNames.filter((name) => name === "status" || changed.includes(name))
      .map((name) => blocks[name]).filter(Boolean).join("\n\n");
  });
}

function sessionBlocks(root: string, taskId: string | null, guidance?: string, dispatchMode?: DispatchMode): Partial<Record<BlockName, string>> {
  const context = readSelectedContext(root, taskId ?? undefined, true);
  if (context.kind === "refused") {
    const discussion = buildSessionContext(root);
    const blocks = discussion.kind === "context" ? contextBlocks(discussion) : null;
    return {
      discussion: blocks?.discussion,
      pitfalls: blocks?.pitfalls,
      guidance,
      status: [
        `选中的 Knit 任务 ${taskId} 读不出来`, ...context.problems,
        ...(discussion.kind === "refused" ? discussion.problems : []),
      ].join("\n"),
    };
  }
  const blocks = contextBlocks(context, dispatchMode);
  return {
    ...blocks,
    status: taskId === null ? "没有选中 Knit 任务。用 knit task list 查看任务，用 knit context --use <id> 选中任务。" : blocks.status,
    guidance,
  };
}
