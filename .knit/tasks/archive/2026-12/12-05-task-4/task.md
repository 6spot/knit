---
id: k-890bf960fac0
title: 审查 Attention 焦点、防削弱门禁只读提醒与收尾细节
status: delivered
stage: null
workflow: feature
verification: self
parent: k-575ddb4a57bd
dependsOn: []
priority: P1
createdAt: 2026-12-05T04:20:38.737Z
---

## 目标与范围

实现主任务设计中的审查 `Attention` 风险焦点与防削弱门禁只读提醒（`.knit/tasks/12-05-task/design.md#3-审查-attention-焦点与防削弱门禁提醒（子任务-3）`），并顺手修正子任务 1 独立审查备注中记录的 2 处细节：

1. **审查报告 `Attention` 风险焦点**（`assets/templates/agents/review.md`、`src/application/session-context.ts`）：
   - 更新 `assets/templates/agents/review.md`：要求审查报告末尾增加简洁的 `Attention` 小节，列出 1–3 条最需主会话/人类留意的风险点、边界取舍或未覆盖范围（确无风险写“无”）。
   - 在 `src/application/session-context.ts` 的 `piNoticeLines`（审查结束唤醒通知）中，如果报告包含非“无”的 `Attention` 项，择要带出一行 `留意：` 提示（最多 1–2 条摘要），方便主会话和用户一眼看到风险点。
2. **防削弱门禁只读静态 diff 扫描**（`src/domain/` 或 `src/application/`、`src/application/handoff.ts`、`src/application/run-prepare.ts`、`src/application/delivery.ts`、`src/cli/deliver.ts`）：
   - 新增纯函数扫描 unified diff 新增行（`+` 行，排除 `+++` 路径头及纯文档 `.md` 文件），识别疑似削弱测试或静态检查门禁的改动：
     - 跳过/禁用测试：`.skip(`、`test.skip`、`describe.skip`、`it.skip`、`xit(`、`xdescribe(`、`@Disabled`、`@Ignore`、`pytest.mark.skip`、`t.Skip(`、`#[ignore]`；
     - 屏蔽类型/静态检查：`@ts-ignore`、`@ts-expect-error`、`@ts-nocheck`、`eslint-disable`、`biome-ignore`、`nolint`、`# noqa`、`# type: ignore`。
   - **只提示不机械阻断**：
     - 在审查交接 `<worktree-changes>` 中列出命中项（`文件:行号` + 命中标记，最多列出前 10 条，超出标总数），即使补丁因超字节预算被省略仍保留这份轻量摘要，提醒审查者核查是否合理；
     - 在 `knit deliver --preview` 输出中增加「疑似削弱门禁的改动」提示项（最多列前 10 条，超出标总数），基于本次待提交文件的 `git diff HEAD -- <files>` 与新增未跟踪文件内容扫描。
3. **顺手修正子任务 1 审查备注中的 2 处细节**：
   - `src/application/delivery.ts` 中标记「审查改过（`reviewed`）」时，只统计真正属于审查门禁环节的执行（结合当前工作流判断 `isReviewStage` 或按 `verdict` 为 `pass` / `changes_requested` 判断），避免将 `bugfix` 工种的 `repro` 环节新增的复现测试文件误标为“审查改过”。
   - 更新 `docs/AGENT-INTEGRATION.md` 中残留的旧版单列表 `stages: - id: inspect` 配置示例为新版原子 `stages` + `workflows` 结构，并同步更新 `docs/design/DESIGN.md` 第 5.2 节与第 8.2 节说明。
4. **测试**：为防削弱门禁扫描器、审查交接提醒、`deliver --preview` 提示、`repro` 不误标“审查改过”及 `piNoticeLines` 的 `Attention` 摘录补充测试（内存调用纯函数覆盖模式矩阵 + 端到端冒烟）。

边界与限制：
- **不要修改本仓库根目录下的 `.knit/agents/review.md`、`.knit/workflow.yaml`、`.knit/config.json` 和 `.knit/standards/*`**（均受执行者写保护；本仓库 `.knit/agents/review.md` 由主会话交付后同步）。
- 防削弱门禁扫描只输出只读提示，**不得阻断**派发、审查通过或交付。

## 完成条件

- `assets/templates/agents/review.md` 已增加 `Attention` 风险焦点要求；审查唤醒通知对非空 `Attention` 给出简洁提示。
- 审查交接 `<worktree-changes>` 与 `knit deliver --preview` 均能检出待审/待提交 diff 中的疑似削弱门禁改动（列出 `文件:行号` 与模式，超 10 条标总数），且不阻断流程、不误报 `.md` 文档。
- `bugfix` 工种 `repro` 环节改动的文件在 `deliver --preview` 中不再被误标为「审查改过」。
- `docs/design/DESIGN.md` 与 `docs/AGENT-INTEGRATION.md` 已同步更新。
- 运行 `npm run typecheck`、`npm run build` 和全量 `npm test` 全部通过。

## 待澄清

无。

## 相关资料

- `.knit/tasks/12-05-task/design.md#3-审查-attention-焦点与防削弱门禁提醒（子任务-3）` — 本子任务设计规格
- `assets/templates/agents/review.md` — 审查角色模板
- `src/application/handoff.ts` — 审查交接 `<worktree-changes>` 拼装
- `src/application/run-prepare.ts` — 审查补丁与变更摘要采集
- `src/application/delivery.ts` — 交付预览与「审查改过」标记
- `src/cli/deliver.ts` — 交付预览终端渲染
- `src/application/session-context.ts` — Pi 唤醒通知生成
- `docs/AGENT-INTEGRATION.md` — 更新旧版工作流示例
- `docs/design/DESIGN.md#8-完成与交付` — 更新交付预览提示说明

## 结果

已完成审查 Attention 风险焦点（assets/templates/agents/review.md 与 piNoticeLines 留意摘录）、审查交接与 knit deliver --preview 共用的防削弱门禁只读静态 diff 扫描（src/domain/gate-hits.ts，覆盖 19 种模式、排除 .md、前 10 条加总数且不阻断流程），并修正 delivery.ts 不再将 bugfix 的 repro 改动误标为审查改过，同步更新 docs/AGENT-INTEGRATION.md 与 docs/design/DESIGN.md。验证：npm run typecheck、npm run build、git diff --check 通过；全量 npm test 通过（tests 747 / pass 737 / fail 0 / skipped 10）。
