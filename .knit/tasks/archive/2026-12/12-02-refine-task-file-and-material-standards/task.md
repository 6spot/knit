---
id: k-0fe826f8d494
title: 完善任务文件分层与相关资料编写规范
status: delivered
stage: null
verification: self
parent: null
dependsOn: []
priority: P2
createdAt: 2026-12-02T01:30:27.523Z
---

## 目标与范围

将「相关资料」的阅读理由与章节引用约定、任务目录内的调研证据与独立制品分层、复杂主任务的文件拆法以及高风险任务的回退与止损边界补齐到内置规范，并与现行设计文档的目录布局保持一致。

本次只做文档与规范更新，不改 `src/` 和 `test/` 代码，不新增 `*.jsonl` 上下文清单，也不改动 `handoff.ts` 的资料过滤机制：

- 更新 `assets/standards/task-writing.md`：
  - 明确「相关资料」一行一条，写清仓库内相对路径和简短阅读理由，大文档用 `#标题` 指到具体章节；
  - 明确跨模块或历史系统核对出的现状证据放进任务目录的 `research/`（`task.md` 只留结论和链接），需要独立执行或评审的制品（如 DDL、接口样例）单独成文件；
  - 在交付说明中补充：涉及数据结构变更、线上配置、开关切换或跨服务联调的任务，同时写明异常时的止损或回退边界；普通改动不写。
- 更新 `assets/standards/task-splitting.md`：
  - 补充主任务文件分层约定：共享设计、调研证据或独立制品较长时，在主任务目录按需拆出 `design.md`、`research/` 或独立制品文件；子任务的 `task.md` 在「相关资料」里用 `#标题` 按需引用对应章节，不复制整份设计。
- 更新 `docs/design/DESIGN.md`：
  - 第 2 节目录布局中在 `plan.md、design.md` 旁补上 `research/`，与第 5.1 节已提到的“研究资料”对齐。

全局安装（`npm run pack:install`）不在本次范围内，交付后另行由用户决定是否单独执行。

## 完成条件

### Requirement: 内置任务编写与拆分规范补齐文件分层与相关资料约定

#### Scenario: 规范正文覆盖全部约定且不改动代码机制

- GIVEN 查阅 `assets/standards/task-writing.md`、`assets/standards/task-splitting.md` 和 `docs/design/DESIGN.md`
- WHEN 核对相关资料写法、调研证据与独立制品分层、主任务分层引用、高风险任务回退边界及目录布局
- THEN 三份文档均已按上述约定更新，未改动 `src/` 和 `test/` 代码
- AND 运行 `npm run typecheck`、`npm run build` 以及 `node --test test/standards.test.mjs test/context.test.mjs test/handoff.test.mjs` 全部通过

## 待澄清

## 相关资料

- `assets/standards/task-writing.md` — 待补充相关资料写法、调研/制品分层与高风险回退边界的内置编写规范
- `assets/standards/task-splitting.md` — 待补充主任务分层与子任务按节引用约定的内置拆分规范
- `docs/design/DESIGN.md#2-目录布局` — 核对任务目录布局与第 5.1 节研究资料说明的一致性
- `docs/design/DESIGN.md#31-taskmd` — 核对「相关资料」一行一路径加理由及 `#标题` 章节引用的既有设计

## 结果

已更新 assets/standards/task-writing.md、assets/standards/task-splitting.md 和 docs/design/DESIGN.md：补齐相关资料一行一路径加阅读理由及 #标题 章节引用、调研证据放 research/ 与独立制品单独成文件、主任务分层与子任务按节引用、高风险任务止损与回退边界，并对齐 DESIGN.md 第 2 节目录布局。未改动 src/ 与 test/。本地验证 npm run typecheck、npm run build 及 node --test test/standards.test.mjs test/context.test.mjs test/handoff.test.mjs（39/39 通过，0 失败）全部通过。
