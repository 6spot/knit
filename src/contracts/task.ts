/**
 * 任务的两个文件：`task.md` 的开头字段和 `record.json` 的结构。
 * 解析和写回在 domain/task.ts。
 */
import { arr, bool, int, nullable, num, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";
import { AgentNameSchema, WORKFLOW_STAGE_ID_PATTERN } from "./workflow.js";

export const CONFIG_PATH = ".knit/config.json";
export const RUNTIME_DIR = ".knit/.runtime";
export const RUNS_DIR = `${RUNTIME_DIR}/runs`;
export const RUN_FILES = {
  workerFile: "worker.json",
  paneFile: "pane.json",
  workerLog: "worker.log",
  reportFile: "report.md",
  beforeFile: "before.json",
  afterFile: "after.json",
  messageFile: "message.md",
  systemFile: "system.md",
  resumeIdFile: "resume-id.txt",
  resumeMessageFile: "resume-message.md",
  standardsDigestFile: "standards.sha256",
  coordinatorFile: "coordinator.json",
} as const;
export const TASKS_DIR = ".knit/tasks";
export const TASK_ID_REGEX = /^k-[0-9a-f]{12}$/;
export const TASK_ID_PATTERN = TASK_ID_REGEX.source;
export const RUN_ID_PATTERN = /^r-[0-9a-f]{12}$/;
export const KNIT_TASK_TRAILER = "Knit-Task";

export const TASK_STATUSES = ["draft", "ready", "active", "done", "delivered", "cancelled"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TASK_VERIFICATIONS = ["none", "self", "independent"] as const;
export const TASK_PRIORITIES = ["P0", "P1", "P2", "P3"] as const;

/** 属性的先后就是写回文件时字段的先后。 */
export const TaskFrontmatterSchema = obj({
  id: str({ pattern: TASK_ID_PATTERN }),
  title: str({ minLength: 1 }),
  status: oneOf(TASK_STATUSES),
  stage: nullable(str({ pattern: WORKFLOW_STAGE_ID_PATTERN })),
  workflow: opt(str({ pattern: WORKFLOW_STAGE_ID_PATTERN })),
  verification: oneOf(TASK_VERIFICATIONS),
  parent: nullable(str({ pattern: TASK_ID_PATTERN })),
  dependsOn: arr(str({ pattern: TASK_ID_PATTERN })),
  priority: oneOf(TASK_PRIORITIES),
  createdAt: str({ minLength: 1 }),
});
export type TaskFrontmatter = Static<typeof TaskFrontmatterSchema>;

const tokens = int({ minimum: 0 });
const dollars = num({ minimum: 0 });
export const ModelUsageSchema = obj({
  input: tokens, output: tokens, cacheRead: tokens, cacheWrite: tokens, totalTokens: tokens,
  reasoning: opt(tokens), cacheWrite1h: opt(tokens), imageOutput: opt(tokens),
  cost: obj({ input: dollars, output: dollars, cacheRead: dollars, cacheWrite: dollars, total: dollars,
    totalFromProvider: opt(bool()) }),
});
const RunUsageSchema = obj({ provider: str({ minLength: 1 }), model: str({ minLength: 1 }), usage: ModelUsageSchema });
export type RunUsage = Static<typeof RunUsageSchema>;

export const TaskRunSchema = obj({
  id: str({ minLength: 1 }),
  stage: str({ pattern: WORKFLOW_STAGE_ID_PATTERN }),
  agent: AgentNameSchema,
  batchId: opt(str({ minLength: 1 })),
  executor: opt(str({ minLength: 1 })),
  startedAt: str({ minLength: 1 }),
  endedAt: nullable(str({ minLength: 1 })),
  verdict: nullable(str({ minLength: 1 })),
  /** 失败的原因；正在跑和正常结束时是 null。 */
  failure: nullable(str({ minLength: 1 })),
  resumeBlocked: opt(bool()),
  requirementDigest: str({ minLength: 1 }),
  changedPaths: arr(str({ minLength: 1 })),
  sessionFile: nullable(str({ minLength: 1 })),
  resumeId: nullable(str({ minLength: 1 })),
  usage: opt(arr(RunUsageSchema)),
});
export type TaskRun = Static<typeof TaskRunSchema>;

export const TaskRecordSchema = obj({
  worktreeEnabled: opt(bool()),
  confirmedDigest: nullable(str({ minLength: 1 })),
  changedPaths: arr(str({ minLength: 1 })),
  runs: arr(TaskRunSchema),
  authorization: nullable(str({ minLength: 1 })),
});
export type TaskRecord = Static<typeof TaskRecordSchema>;
