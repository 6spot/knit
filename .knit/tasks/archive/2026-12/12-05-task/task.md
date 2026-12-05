---
id: k-575ddb4a57bd
title: Knit 第一、二档能力升级：工种工作流、默认连续推进、审查增强、CLI 与评测
status: delivered
stage: null
verification: self
parent: null
dependsOn: []
priority: P1
createdAt: 2026-12-05T02:10:22.024Z
---

## 目标与范围

本任务为主任务，统筹 Knit 第一、二档能力升级的方向、共享设计与子任务分批落地；主任务本身不产出代码，具体改动全部在子任务中完成与验证。

由于 Knit 仍处于新项目阶段、无须背负老项目兼容包袱，本轮升级按第一性原理直接收敛到终态结构（详见同目录 `design.md`）：
1. **工种工作流底座**：`.knit/workflow.yaml` 统一改为「顶层 `stages` 原子环节字典 + `workflows` 工种编排映射」（预置 `feature`、`bugfix`、`refactor`、`investigate`），`task.md` 新增 `workflow` 字段，新增 `repro` 与 `investigate` 角色模板。
2. **默认连续推进**：`knit run start <id>` 默认沿所属工种自动连续推进至 `close` / 裁决 / 阻塞 / 失败 / 返工上限后一次性唤醒主会话，显式 `--step`（Pi 工具 `step: true`）走单步模式。
3. **审查与交付质量增强**：审查报告增加 `Attention` 风险焦点；审查交接与 `deliver --preview` 增加疑似削弱测试/静态检查门禁的只读提示。
4. **Agent 友好 CLI 细节**：只读查询（`task list/show`、`run status`、`standards list`）统一支持 `--json`；`task cancel` 增加 `--preview`。
5. **内部研发评测武器**：在 `scripts/eval/` 构建内置规范与工种流程的盲测消融脚手架（不进 npm 发布包；调用真实模型跑首轮实验另行授权）。

### 子任务清单（分批登记）

- [x] **子任务 1（独立审查 `independent`）**：工作流契约重构为原子 `stages` + `workflows` 工种编排，新增任务 `workflow` 字段与 `repro`/`investigate` 角色模板 — 已交付：`工作流契约重构为原子 stages 与 workflows 工种编排（k-e8211fe53b45）`，提交 `1210b80`（引用 `design.md#1-原子环节与工种工作流（子任务-1）`）
- [x] **子任务 2（独立审查 `independent`，依赖子任务 1）**：`knit run start` 默认连续推进与 `--step` 单步模式、等待唤醒汇总与一键取消 — 已交付：`run start 默认连续推进工作流并支持 --step 单步模式（k-ec70f9ca989d）`，提交 `10860ae`（引用 `design.md#2-默认连续推进与---step-单步模式（子任务-2）`）
- [x] **子任务 3（`self`，依赖子任务 1）**：审查报告 `Attention` 焦点与审查交接/`deliver --preview` 防削弱门禁只读提醒，并顺手修正子任务 1 审查备注中的 2 处细节（`src/application/delivery.ts` 避免将 `repro` 改动误标为“审查改过”；同步 `docs/AGENT-INTEGRATION.md` 中的旧示例） — 已交付：`审查 Attention 焦点、防削弱门禁只读提醒与收尾细节（k-890bf960fac0）`，提交 `8397d81`（引用 `design.md#3-审查-attention-焦点与防削弱门禁提醒（子任务-3）`）
- [x] **子任务 4（`self`，依赖子任务 1、2）**：只读 CLI 命令统一 `--json` 与 `knit task cancel --preview` — 已交付：`只读 CLI 统一支持 --json 与 task cancel --preview（k-2475fc2d2b65）`，提交 `41bfb4e`（引用 `design.md#4-agent-友好-cli-细节补齐（子任务-4）`）
- [x] **子任务 5（`self`，依赖子任务 1、2）**：仓库内 `scripts/eval/` 规范与流程盲测消融脚手架（离线验证，不含真实模型调用） — 已交付：`仓库内 scripts/eval 规范与流程盲测消融脚手架（k-7a4b795dfe08）`，提交 `bb3b0b0`（引用 `design.md#5-仓库内规范与流程盲测消融脚手架（子任务-5）`）

范围外与延后：
- 第三档方向（多 Worktree 竞争探索 `arena`、重型应用验证框架与形式化验证 TLA+）暂不纳入本主任务。
- 全局安装（`npm run pack:install`）与调用真实模型运行首轮评测实验均单独授权执行，不包含在上述代码子任务中。

## 完成条件

- 上述 5 个子任务全部登记、完成、通过各自验收（含全量 `npm test`）并交付归档。
- `docs/design/DESIGN.md` 与实际实现、默认模板及 CLI 契约保持一致。
- 本仓库 `.knit/workflow.yaml` 与 `.knit/agents/` 已同步升级至新工作流结构并通过 `knit workflow validate --env`。

## 待澄清

无。

## 相关资料

- `.knit/tasks/12-05-task/design.md` — 本主任务 5 个子任务的共享设计锚点
- `docs/design/DESIGN.md` — Knit 现行设计文档（随子任务同步更新）
- `src/contracts/workflow.ts` — 现行工作流 schema 契约
- `src/contracts/task.ts` — 现行任务 frontmatter 与运行记录契约
- `src/domain/progress.ts` — 下一步推进、审查门控与会话环节推导逻辑
- `src/application/run-control.ts` — 执行派发、等待与取消入口

## 结果

第一、二档能力升级全部 5 个子任务已完成、通过验证并交付合入 main：1) k-e8211fe53b45（1210b80，独立审查 pass）重构工作流契约为原子 stages 与 workflows 工种编排，并同步升级本仓库 .knit/workflow.yaml 与角色模板（6d2df5b）；2) k-ec70f9ca989d（10860ae，独立审查 pass）实现 knit run start 默认连续推进与 --step 单步模式，刷新主会话规则副本（6be236b）；3) k-890bf960fac0（8397d81）新增审查 Attention 焦点、防削弱门禁只读提醒并修正收尾细节，同步本地 review.md（32c1f2e）；4) k-2475fc2d2b65（41bfb4e）统一只读 CLI --json 输出并新增 task cancel --preview；5) k-7a4b795dfe08（bb3b0b0）新增仓库内 scripts/eval 离线盲测消融脚手架。各子任务均通过 npm run typecheck、npm run build 及全量 npm test（最终全量 tests 752 / pass 742 / fail 0 / skipped 10），docs/design/DESIGN.md 与实现一致。
