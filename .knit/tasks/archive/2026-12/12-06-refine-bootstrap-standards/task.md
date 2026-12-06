---
id: k-e307c4f80e59
title: 完善开发规范初始化模板
status: delivered
stage: null
workflow: feature
verification: self
parent: null
dependsOn: []
priority: P2
createdAt: 2026-12-06T15:45:04.452Z
---

## 目标与范围

总结在真实绿地项目（已有锁定架构设计、尚未编写业务源码）中执行 `bootstrap-standards` 初始化任务时暴露出的问题，完善模板 `assets/templates/tasks/bootstrap-standards.md`，并同步更新 `docs/design/DESIGN.md` 第 4 节对应表述，防止后续项目生成 `.knit/standards/development.md` 时再次出现定位跑偏、内容重复和超前占位。

具体补充 4 条指导原则（保持模板简短克制）：
1. **与内置 `engineering.md` 分工**：明确 `implement, review` 环节已默认注入 `knit:standards/engineering.md`，`.knit/standards/development.md` 不重复通用工程底线，只写项目特化的语言/技术栈红线、模块边界、错误处理、测试组织、构建验证和高风险审查门槛。
2. **与 `AGENTS.md` 不重复**：同一条规则只写一处；`AGENTS.md` 已写的项目定位、目录地图、文档索引与顶层原则不抄进 `development.md`，需要变成可执行护栏时只写具体检查标准。
3. **不把架构/业务细则抄成全局规范**：`development.md` 会在适用环节全量注入，单模块的状态机转移细节、具体阶段的实现方案留在设计文档，由对应任务在「相关资料」按需引用。
4. **无业务源码但已有锁定设计的绿地项目**：允许用户选择取消任务，或只基于已锁定架构与用户明确拍板的工程基线写一版最小护栏；不预写尚未落地的目录细目或不可执行的“待补全”命令占位（留待骨架建立后补充）。

范围外：不改动 `knit init` 的触发逻辑、不修改 `test/init.test.mjs` 的断言结构（仅验证模板测试通过），不执行 `npm run pack:install`。本任务由主会话直接完成。

## 完成条件

- `assets/templates/tasks/bootstrap-standards.md` 已纳入上述 4 条原则，行文简洁清晰，保留既有结构与核心步骤。
- `docs/design/DESIGN.md` 第 4 节对 `bootstrap-standards` 初始化任务的描述与更新后的模板一致。
- `npm run typecheck`、`npm run build` 和全量 `npm test`（含 `test/init.test.mjs`）全部通过。
- 改动留在工作区，待用户确认后决定是否预览并交付。

## 待澄清

无。

## 相关资料

- `assets/templates/tasks/bootstrap-standards.md` — 待完善的开发规范初始化任务模板
- `docs/design/DESIGN.md#4. 规范` — 核对初始化任务的设计描述与模板是否一致
- `assets/standards/engineering.md` — 核对 `implement, review` 默认注入的通用工程规范边界
- `test/init.test.mjs` — 核对 `knit init` 对 `bootstrap-standards.md` 模板的测试断言

## 结果

已更新 assets/templates/tasks/bootstrap-standards.md 和 docs/design/DESIGN.md，补充与内置 engineering.md 及 AGENTS.md 的职责边界、禁止抄录单模块架构/业务细则、以及绿地项目最小护栏与禁预写占位的指引；npm run typecheck、npm run build 和全量 npm test（744 pass / 0 fail / 10 skipped）均通过。
