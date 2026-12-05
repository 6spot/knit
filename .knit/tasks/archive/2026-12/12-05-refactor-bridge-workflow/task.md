---
id: k-b917e637b803
title: 拆分 Pi 桥接模块并精简工作流解析与环境预检
status: delivered
stage: null
workflow: refactor
verification: independent
parent: k-e5dc50fb3de0
dependsOn:
  - k-dbe0c69dd646
priority: P2
createdAt: 2026-12-05T07:26:39.361Z
---

## 目标与范围

落地全仓代码清理的「批次 B」：
1. 将体量最大的 `src/adapters/pi/bridge.ts`（848 行）按职责拆分为入口编排与内部模块（工具、上下文、监控），同时替换为契约枚举常量、统一派发回执解析，并为定时刷新 `refreshStatus` 补齐 `try/catch`。
2. 精简 `src/contracts/workflow.ts` 与 `src/domain/workflow.ts`（746 行）：`TOOL_CAPABILITIES` 单一来源生成 schema 与报错文案、删除不可达 `unsupported_version` 死分支、消除 `thinking` 双轨重复校验、`cyclicStageIds` 无无限回退环节时早退。
3. 抽取共享执行器目标解析函数，供 `src/application/run-prepare.ts` 与 `src/cli/project.ts`（`workflow validate --env`）共用，并让 Pi 环境检查走 `builtinAgents.pi.checkDispatch`。

范围外：不触及 `run-*` 循环依赖重构、写锁/等待/取消/交付 IO 优化、`worktreeEnabled` 旧记录清理与 `progress.ts`（留给 `k-45200f21f9de`）。

## 完成条件

### Requirement: Pi 桥接按职责拆分且保持对外契约与异常兜底
#### Scenario: 模块拆清、枚举复用且定时刷新不抛未捕获异常
- WHEN 检查拆分后的 `src/adapters/pi/bridge*.ts` 并运行 `node --test test/bridge.test.mjs test/bridge-run.test.mjs`
- THEN `bridge.ts` 对外导出与运行时行为完全不变，不再手写契约枚举或重复 3 处派发回执正则，`refreshStatus` 中 `findTask` 有异常兜底且相关测试全绿

### Requirement: 工作流契约与解析消除重复硬编码、死分支与双轨校验
#### Scenario: 能力枚举同源、死分支清理且报错行为不回归
- WHEN 检查 `src/contracts/workflow.ts` 与 `src/domain/workflow.ts` 并运行 `node --test test/workflow.test.mjs`
- THEN 能力列表不再三处硬编码，`unsupported_version` 死分支与 `thinking` 双轨重复校验已消除，`tools: [write, invalid]` 仍按既有契约同时报两条错误，全部工作流单测通过

### Requirement: `workflow validate --env` 复用统一执行器解析与适配器预检
#### Scenario: 环境预检不重复实现目标解析与 Pi 可执行文件查找
- WHEN 检查 `src/cli/project.ts` 与 `src/application/run-prepare.ts` 并运行 `node --test test/workflow-cli.test.mjs` 与全量 `npm run typecheck && npm run build && npm test`
- THEN `reportEnvironment` 复用共享执行器目标解析并调用 `builtinAgents.pi.checkDispatch`，全量构建与测试全部通过

## 待澄清

## 相关资料

- `.knit/tasks/12-05-codebase-cleanup/design.md#批次-b` — 批次 B 改动清单与约束
- `src/adapters/pi/bridge.ts` — 待拆分的 Pi 主会话桥接
- `src/contracts/workflow.ts` — 工作流契约与能力枚举
- `src/domain/workflow.ts` — 工作流解析与校验
- `src/cli/project.ts` — `workflow validate --env` 入口
- `src/application/run-prepare.ts` — 派发执行器解析来源

## 结果

已完成批次 B（10 个文件，含拆分出的 bridge-context.ts / bridge-monitor.ts / bridge-tools.ts）并通过 Antigravity 独立审查（pass，0 修改）：Pi 桥接入口由 848 行缩至 19 行并复用契约枚举与统一回执解析、为 refreshStatus 补齐异常兜底；contracts/workflow.ts 与 domain/workflow.ts 以 TOOL_CAPABILITIES 单一来源生成校验与报错、消除 unsupported_version 死分支和 thinking 双轨校验、无无限回退环节时早退环检测；workflow validate --env 与 run-prepare.ts 共用 resolveExecutor 且走 builtinAgents.pi.checkDispatch()。主终端全量验证：npm run typecheck、npm run build、npm run pack:check（89 文件 clean）与 npm test（752 项：742 通过、0 失败、10 跳过）全部通过。
