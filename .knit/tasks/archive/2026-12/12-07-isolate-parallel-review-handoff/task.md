---
id: k-9ad01211018d
title: 隔离并行环节同阶段重派的跨执行者报告交接
status: delivered
stage: null
workflow: feature
verification: independent
parent: null
dependsOn: []
priority: P1
createdAt: 2026-12-07T13:14:21.923Z
---

## 目标与范围

修复多执行器并行环节（如对抗审查 `review`）在未经过其他环节、直接同阶段重派时，将上一批其他并行成员的报告与结论喂给对手执行者的交接泄漏问题，对齐 `docs/design/DESIGN.md` 第 7.1 节的设计设想。

当前 `src/application/run-prepare.ts` 固定取 `previous = batches.at(-1)` 作为全批共享的上一批报告：
- 经过 `implement` → `review` 时，`batches.at(-1)` 是 `implement` 批次，每位审查者拿到实现报告和自己上次的审查报告，符合预期。
- 但当并行 `review` 批次因某成员失败或 `blocked` 交回主会话、主会话直接重派 `review`（无论是全新会话还是续聊）时，`batches.at(-1)` 是刚结束的 `review` 批次本身，导致每位审查者的 `message.md`（`<previous-report>`）和 `resume-message.md`（报告路径与结论列表）都收到了**同批其他审查者的结论和报告**，破坏了多模型独立盲审的隔离性；同时在全新会话重派时反而丢掉了最近一次上游环节（如 `implement`）的报告。

- 改动范围：
  - 调整 `src/application/run-prepare.ts`（以及必要时 `src/application/handoff.ts`）对 `previous` 与 `own` 的选择规则：
    - **新会话交接（`message.md`）**：当本次派发的环节是多执行器环节（`stage.executors.length > 1`）且上一已完成批次与当前环节相同（同环节重派）时，`<previous-report>` 应取**最近一次非当前环节的已完成批次**（如最近的 `implement` 报告，不存在则为空），而本执行器自己上一轮在本环节的报告继续通过 `<own-last-report>` 单独给出，不包含同批其他并行成员的报告。
    - **续聊增量交接（`resume-message.md`）**：多执行器同环节续聊重派时，不把同批其他并行成员的报告路径或结论写入 `resume-message.md`；仅传入主会话 `<main-instruction>`、如跨环节则传入上一非本环节批次的报告、以及本执行器自身上次失败的恢复提示（如有）和执行规则。
    - 保持单执行器环节以及跨环节流转（如 `review` → `implement` 返工时实现者仍能看到全部审查成员的报告、`implement` → `review` 时审查者仍能看到实现报告和自己上次审查报告）的既有行为不变。
  - 检查并同步更新 `docs/design/DESIGN.md` 第 5.1、7.1 节中关于并行同环节重派交接内容的表述，确保设计与实现逐项一致。
  - 补充单元测试覆盖上述场景。
- 不在范围：不改变主会话收到的裁决通知（`arbitrationNotice` 仍向主会话列出所有成员报告）；不改动状态推进或新增单成员重跑功能（后者在独立任务 `k-aa1a4cf26855` 中讨论）。

## 完成条件

### Requirement: 多执行器同环节全新会话重派不泄漏其他并行成员报告
多执行器环节因失败或受阻直接同阶段重派（如 `review` → `review`）时，每位成员的全新交接 `message.md` 不得包含同批其他并行成员的报告与结论，且仍保留最近一次上游非本环节的报告和自己上一次的报告。

#### Scenario: 并行审查失败后全新重派审查，每位成员只见实现报告与自己上次报告
- GIVEN 任务已完成 `implement` 批次（`r-impl`），随后进行了第 1 批并行 `review`（`pi-review` 给出 `pass`、`agy-review` 失败或 `blocked`）
- WHEN 主会话直接重派 `review` 环节（指定 `--fresh` 或未开启 `resume`）
- THEN `agy-review` 的 `message.md` 中 `<previous-report>` 仅包含 `r-impl` 的报告，不包含 `pi-review` 的报告路径、正文或 `pass` 结论
- AND `pi-review` 的 `message.md` 中 `<previous-report>` 仅包含 `r-impl` 的报告，`<own-last-report>` 仅包含 `pi-review` 自己的上一轮报告，不包含 `agy-review` 的报告或失败记录

### Requirement: 多执行器同环节续聊重派不泄漏其他并行成员报告
多执行器环节开启 `resume: true` 并直接同阶段续聊重派时，每位成员的 `resume-message.md` 不得包含其他并行成员的报告路径、结论或正文。

#### Scenario: 并行审查受阻后续聊重派审查
- GIVEN 任务开启 `review.resume: true`，第 1 批并行 `review` 中 `pi-review` 给出 `blocked`、`agy-review` 给出 `pass`
- WHEN 主会话携带 `--instruction` 直接重派 `review` 环节
- THEN `pi-review` 的 `resume-message.md` 不包含 `agy-review` 的报告路径或 `pass` 结论
- AND `agy-review` 的 `resume-message.md` 不包含 `pi-review` 的报告路径或 `blocked` 结论

### Requirement: 跨环节交接行为保持不变
并行审查结束后切回实现环节，或实现返工后再进并行审查环节时，既有交接内容不受影响。

#### Scenario: 并行审查打回实现环节时实现者仍收到全员审查报告
- GIVEN 并行 `review` 批次中 `pi-review` 给出 `pass`、`agy-review` 给出 `changes_requested`
- WHEN 主会话携带 `--instruction` 派发 `implement` 返工
- THEN `implement` 的 `message.md`（或续聊 `resume-message.md`）仍包含上一批 `pi-review` 与 `agy-review` 的报告信息

#### Scenario: 实现返工后重新进入并行审查
- GIVEN 任务依次完成了 `implement`（R1）→ 并行 `review`（R1）→ `implement`（R2）
- WHEN 再次派发并行 `review`（R2）
- THEN 每位审查者的 `message.md` 包含 `implement`（R2）作为 `<previous-report>`，以及各自在 `review`（R1）的报告作为 `<own-last-report>`，不包含对手的 `review`（R1）报告

### 验证方式

- 运行 `npm run typecheck`、`npm run build`，退出码均为 `0`。
- 运行交接与派发准备相关测试文件（`node --test <test-files>`），新增与既有测试全部通过。
- 涉及核心交接与派发链路，补跑一次全量 `npm test` 确认无回归。
- 交付：改动留在任务分支，不提交、不切分支，交回主会话核对并交付。

## 待澄清

无。

## 相关资料

- `.knit/tasks/12-07-isolate-parallel-review-handoff/research/incident-cross-executor-leak.md` — 真实同环节重派交接泄漏实证摘录。
- `docs/design/DESIGN.md#5.1 给谁什么` — 核对全新会话与续聊交接内容约定。
- `docs/design/DESIGN.md#7.1 返工` — 核对并行复审交接设想。

## 结果

已在 src/application/run-prepare.ts 中隔离多执行器同环节重派的交接报告：全新会话重派改取最近一次非当前环节的已完成批次作为 previous-report（同时保留各成员自己的 own-last-report），续聊重派不再把同批其他并行成员的报告路径与结论写入 resume-message.md，跨环节与单执行器交接保持不变；同步更新 docs/design/DESIGN.md 第 5.1、7.1 节并在 test/run-prepare.test.mjs 补充测试。已运行 npm run typecheck、npm run build 及 node --test test/run-prepare.test.mjs test/handoff.test.mjs（46/46 通过）。

未通过 Knit 独立审查记录，按说明完成：用户明确指示由主会话按顺序直接执行全部任务并逐个提交归档，无需按工作流派发
