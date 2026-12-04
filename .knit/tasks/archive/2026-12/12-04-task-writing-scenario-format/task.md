---
id: k-7870623c2407
title: 补齐任务编写规范中的完成条件场景格式说明
status: delivered
stage: null
verification: self
parent: null
dependsOn: []
priority: P2
createdAt: 2026-12-04T06:32:10.557Z
---

## 目标与范围

讨论阶段注入给主会话的内置规范（`assets/standards/task-writing.md` 与 `assets/standards/discussion.md`）目前未说明「完成条件」的场景写法和适用边界，也未说明 `verification: independent` 任务在 `knit task ready` 时需要提供合法场景。导致主会话在讨论中建独立审查草稿时容易把完成条件写成普通列表，草稿停留在 `draft（待完善）`。

已定做法：
1. 仅修改 `assets/standards/task-writing.md`，在「写清验证」之前新增「写清完成条件」条目：
   - 明确分层：普通任务（`self`、`none`，如改文案、补文档、简单调整）直接用文字或列表写清结果与核对方式即可，不必硬套场景；需要独立审查的任务（`verification: independent`）须把可验证的行为写成 `Requirement` / `Scenario` 场景，否则无法通过 `knit task ready`；有行为变化的其他任务也可以这样写。
   - 写明与 `src/domain/task-requirements.ts`、`docs/design/DESIGN.md` 第 3.1 节一致的格式要求与示例：标题用半角冒号加空格（`### Requirement: 名称`、`#### Scenario: 名称`），步骤用顶格列表且关键字大写（`GIVEN` / `WHEN` / `THEN` / `AND`，每个场景包含 `WHEN` 和 `THEN`），通用构建或测试命令可留在区段内以普通列表补充。
2. 不改动 `knit task new` 生成的初始 `task.md` 骨架与创建输出，避免空草稿带占位场景触发写法报错。

涉及文件：`assets/standards/task-writing.md`。

范围外：
- 不改变 `src/domain/task-requirements.ts` 现有的场景解析语法和校验规则。
- 不修改 `src/application/task-store.ts` 与 `src/cli/task.ts`。

## 完成条件

- `assets/standards/task-writing.md` 已在「写清验证」前补充「写清完成条件」条目，明确区分普通任务（`self` / `none`）与独立审查任务（`independent`）的完成条件写法，并附与 `SCENARIO_FORMAT_EXAMPLE` 一致的格式示例。
- `npm run typecheck`、`npm run build` 及内置规范相关测试通过。

## 待澄清

无。

## 相关资料

- `assets/standards/task-writing.md` — 核对当前「写清验证」附近措辞与插入位置。
- `src/domain/task-requirements.ts` — 核对 `SCENARIO_FORMAT_EXAMPLE` 与场景解析规则。
- `docs/design/DESIGN.md` — 核对第 3.1 节中关于「完成条件」Requirement／Scenario 的设计约定。

## 结果

已在 assets/standards/task-writing.md 的「写清验证」前补充「写清完成条件」条目，明确区分普通任务（self / none）直接用文字或列表写结果与核对方式，以及独立审查任务（verification: independent）按 Requirement / Scenario（含 WHEN 与 THEN）编写场景的要求，并附与 SCENARIO_FORMAT_EXAMPLE 一致的格式示例；不改动 knit task new 骨架与创建输出。验证：npm run typecheck、npm run build、git diff --check 均通过；node --test test/standards.test.mjs test/context.test.mjs test/host-hook.test.mjs test/handoff.test.mjs test/init.test.mjs 86/86 通过；node --test test/bridge.test.mjs 31 项中 28 通过、3 项条件跳过（需 Pi 1.7.0）、0 失败。
