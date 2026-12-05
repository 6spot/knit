---
id: k-2475fc2d2b65
title: 只读 CLI 统一支持 --json 与 task cancel --preview
status: delivered
stage: null
workflow: feature
verification: self
parent: k-575ddb4a57bd
dependsOn: []
priority: P2
createdAt: 2026-12-05T04:42:36.524Z
---

## 目标与范围

补齐主任务设计中的 Agent 友好 CLI 细节（`.knit/tasks/12-05-task/design.md#4-agent-友好-cli-细节补齐（子任务-4）`），让只读查询命令统一提供稳定可解析的 JSON 输出，并给不可逆的 `task cancel` 增加只读预览模式：

1. **只读查询命令统一支持 `--json`**（`src/cli/task.ts`、`src/cli/run.ts`、`src/cli/project.ts`）：
   - `knit task list [--archive] [--grep ...] [--limit ...] --json`：输出单一 JSON 对象，包含 `archive`（布尔）、`total`（匹配总数）、`limit`（上限或 `null`）、`tasks`（含 `id`、`title`、`status`、`stage`、`workflow`、`priority`、`parent`、`dependsOn`、`blockedBy`、`dir`、`readiness`、`running`、`createdAt` 等核心结构化字段）、`broken`（损坏目录列表）及 `unmergedBranches`（活跃模式下的未合并孤儿分支）。
   - `knit task show <id> --json`：输出单一 JSON 对象，包含任务元数据（`id`、`title`、`status`、`stage`、`workflow`、`verification`、`priority`、`parent`、`dependsOn`、`dir`、`worktree`、`commit`、`clarifications`、`changedPaths`、`runs` 及可读状态/下一步信息）。
   - `knit run status <id> --json`：输出单一 JSON 对象，包含 `buildTaskStatus` 的核心结构化字段（任务 ID、标题、工种、状态、当前/上一次运行、协调器状态、环节链、下一步动作、目录与 Worktree 信息）。
   - `knit standards list --json`：输出单一 JSON 对象，包含 `standards` 数组（每项含 `path`、`title`、`builtin`、`stages`、`unknownStages`、`bytes`、`problems`、`status`）。
   - 以上命令不传 `--json` 时输出保持完全不变；发生错误时均走 stderr 并返回非零退出码（不向 stdout 输出半截 JSON）。
2. **`knit task cancel <id> --preview`**（`src/application/task-store.ts` 或 `src/application/delivery.ts`、`src/cli/task.ts`）：
   - 与 `knit deliver --preview` 对称：增加 `--preview`（可与 `--reason` 省略并用，预览时 `--reason` 可选），保持完全只读（不写 `task.md`、不移动目录、不删 Worktree/分支、不持写锁阻塞）。
   - 预览前核对取消前置条件（任务存在、未交付/未取消、无活跃执行或活跃协调器），不满足时给出与真实取消一致的拒绝原因。
   - 预览输出清晰列出：任务标题与 ID、目标归档路径（`.knit/tasks/archive/<YYYY-MM>/...`）、是否会强制删除独立 Worktree 与 `knit/*` 分支（当前检出模式明确说明保留检出与未提交改动），以及该独立 Worktree 中将被永久丢弃的未提交改动统计（文件数，并列出前 10 个待丢弃路径，超出标总数）。
   - 支持 `knit task cancel <id> --preview --json` 返回结构化预览结果（方便 Agent 读取）。
3. **文档与测试**：
   - 同步更新 `docs/design/DESIGN.md` 第 8.3 节与第 9 节，记录四个只读命令的 `--json` 选项与 `knit task cancel --preview` 行为。
   - 补充覆盖上述 4 个 `--json` 命令与 `knit task cancel --preview`（含无 Worktree、干净 Worktree、带未提交改动 Worktree 及拒绝预览场景）的测试，确保 `--preview` 不改变磁盘与 Git 状态。

边界与限制：
- **不要修改本仓库根目录下的 `.knit/workflow.yaml`、`.knit/agents/*`、`.knit/config.json`、`.knit/standards/*` 和 `.agents/plugins/knit/*`**。
- 不包含全局安装（`npm run pack:install`）。

## 完成条件

- `knit task list`、`knit task show`、`knit run status`、`knit standards list` 均支持 `--json`，输出合法且结构稳定的单一 JSON 对象；不加 `--json` 时文本输出与既有行为一致。
- `knit task cancel <id> --preview`（及 `--preview --json`）完全只读，准确报告归档目标、Worktree/分支强制清理范围与待丢弃未提交文件统计，且不改动任务、归档或 Git 状态。
- `docs/design/DESIGN.md` 已同步更新。
- 运行 `npm run typecheck`、`npm run build` 和全量 `npm test` 全部通过。

## 待澄清

无。

## 相关资料

- `.knit/tasks/12-05-task/design.md#4-agent-友好-cli-细节补齐（子任务-4）` — 本子任务设计规格
- `src/cli/task.ts` — `task list`、`task show`、`task cancel` 命令实现
- `src/cli/run.ts` — `run status` 命令实现
- `src/cli/project.ts` — `standards list` 命令实现
- `src/application/session-context.ts` — `buildTaskStatus` 状态结构
- `src/application/task-store.ts` — 任务取消与 Worktree 清理统计逻辑
- `docs/design/DESIGN.md#9-命令与工具` — 待同步更新的命令说明

## 结果

已为 task list、task show、run status、standards list 统一新增 --json 输出（错误仍走 stderr 与非零退出码，文本输出不变），并新增只读的 knit task cancel <id> --preview [--json]（可省略 --reason，列出归档路径、强制清理范围及去重后的待丢弃文件数与前 10 条路径），同步更新 docs/design/DESIGN.md 第 8.3/9 节与测试。验证：npm run typecheck、npm run build、git diff --check 通过；全量 npm test 通过（tests 752 / pass 742 / fail 0 / skipped 10）。
