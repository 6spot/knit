---
id: k-633011744550
title: 修正独立审查任务跳过审查到达收尾时的下一步提示
status: delivered
stage: null
workflow: feature
verification: self
parent: null
dependsOn: []
priority: P2
createdAt: 2026-12-09T06:45:52.267Z
---

## 目标与范围

修复「`verification: independent` 的任务跳过独立审查直接进入 `close` 阶段（例如 `bugfix` 工种在 `repro` 环节给出 `not_reproduced` 命中 `not_reproduced: deliver`）时，下一步提示仍引导运行常规 `knit task close --result`，而执行该命令又会被 `closeTask` 门禁拒绝要求 `--reason`」的提示自相矛盾问题。

做法与边界：
- **不改动状态推进规则（`src/domain/progress.ts`）与结单门禁（`src/application/task-lifecycle.ts`）**；
- 在 `src/application/session-context.ts` 中，当 `step.kind === "close"` 且 `verification === "independent"` 且 `lastPassedReview(task.record) === undefined` 时：
  - CLI/钩子文本提示改为明确告知无 Knit 独立审查通过记录，给出两条合法路径：带 `--reason <说明>` 运行 `knit task close <id> --result <总结> --reason <说明>`，或确认无需修复时运行 `knit task cancel <id> --reason <原因>`；
  - Pi 工具模式（`tools: true`）对应给出 `knit_task action=close ... reason=<说明>` 与 `knit_task action=cancel ... reason=<原因>`；
- 在 `src/application/run-prepare.ts` 的 `step.kind === "close"` 拒绝提示中保持同样一致的文案，避免对已收尾的无审查任务误调 `run start` 时仍提示常规 `knit task close`；
- 在既有 `test/context.test.mjs` 补充单测，覆盖 `bugfix` + `independent` 在 `repro` 返回 `not_reproduced` 后的 CLI/Pi 下一步提示，同时确认已有 `pass` 审查记录或 `self` 验证任务保持原有常规 `task close` 提示不变。

## 完成条件

- `bugfix` + `verification: independent` 在 `repro` 返回 `not_reproduced`（无 `lastPassedReview`）到达 `close` 时，`session-context`（CLI 与 Pi 工具模式）与 `prepareRun` 均明确提示需带 `--reason` 结单或用 `task cancel` 取消，不再引导会立刻被拒的常规 `task close`。
- 具备有效 `lastPassedReview` 的 `independent` 任务，以及 `self`/`none` 任务到达 `close` 时，仍保持原有常规 `task close` 提示。
- `test/context.test.mjs` 新增测试通过；`npm run typecheck`、`npm run lint`、`npm run build`、`node --test test/architecture.test.mjs test/context.test.mjs test/run-prepare.test.mjs` 全部通过。

## 待澄清

无。

## 相关资料

- `src/application/session-context.ts` — 查看 `step.kind === "close"` 的下一步提示生成逻辑
- `src/application/run-prepare.ts` — 查看 `step.kind === "close"` 时的拒绝提示文案
- `test/context.test.mjs` — 在既有主题测试中追加未复现跳审查收尾提示用例

## 结果

已修正独立审查任务跳过审查到达 close 时的下一步提示（CLI 与 Pi 工具模式）及 run-prepare 拒绝提示：当 verification=independent 且无 lastPassedReview 时，明确引导带 --reason 结单或用 task cancel 取消；具备审查通过记录或 self 任务保持原常规提示。验证：npm run typecheck、npm run lint（67 个 TS 文件全过）、npm run build 及 node --test test/architecture.test.mjs test/context.test.mjs test/run-prepare.test.mjs 共 45 项全部通过（0 失败）。
