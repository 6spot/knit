---
id: k-45200f21f9de
title: 解除执行模块循环依赖、优化写锁等待取消与交付 IO 并清理旧兼容
status: delivered
stage: null
workflow: refactor
verification: independent
parent: k-e5dc50fb3de0
dependsOn:
  - k-b917e637b803
priority: P2
createdAt: 2026-12-05T07:26:44.526Z
---

## 目标与范围

落地全仓代码清理的「批次 C」（高风险核心链路，独立审查）：
1. 解除 `src/application/run-*` 之间的 5 组运行时循环导入（移除 `run-prepare.ts` 的 `RUNS_DIR` 重导出、抽出运行目录文件名/任务锁/轮次/日志叶子模块）；消除 `run-execute.ts` 对 `"agy-cleanup-error"` 的跨层硬编码；复用 `insideGit`、`readTask`、`unfinishedRunRefusal`、`coordinatorWriteRefusal`。
2. 优化核心链路多余 IO 与子进程：`withTaskWriteLock` 持锁后透传 `LoadedTask`；`waitRun` 按最新 `run.id` 缓存无协调器状态；`cancelRun` 复用 `processTable()` 与 `{ includeWorktrees: false }` 并处理零调用的 `stopRunProcesses`；`delivery.ts` 批量化 `ignoredPaths` 消除逐文件 `git check-ignore` 循环并复用 `projectCheckout(root).branch`；循环外缓存多依赖与清理扫描中的重复 Git/目录读取。
3. 清理历史兼容与核心链路死代码：清理 `worktreeEnabled` 缺失时的旧记录兼容分支（统一按 `existingTaskWorktree` 判定）、删除 `src/domain/progress.ts` 零引用的 `countedRuns`/`resumableRun` 及冗余运行中判定、收敛 `src/infrastructure/process.ts` 空壳 `sameProcessStart`。
4. 核实并收口 `src/adapters/antigravity/execution.ts:258` 窗格模式的环境变量清理策略，避免向 Antigravity 执行者泄漏宿主的 `MAIN_SESSION_KEYS`。

范围外：不改动 `.knit/tasks/12-05-codebase-cleanup/design.md#后续复核的合理边界` 中列出的合理运行期安全与平台边界。

## 完成条件

### Requirement: `src/application/run-*` 无运行时循环依赖且运行期产物文件名收口
#### Scenario: 核查导入图与适配器清理契约
- WHEN 检查 `src/application/run-*.ts` 的导入依赖与运行时文件名常量，以及 `run-execute.ts` 的清理逻辑
- THEN `run-prepare`、`run-control`、`run-coordinator`、`run-execute`、`run-finish` 之间不存在运行时循环依赖，`RUNS_DIR` 不再经 `run-prepare.ts` 重导出，运行目录文件名集中管理，应用层不再硬编码 `"agy-cleanup-error"`

### Requirement: 写锁、等待、取消与交付消除冗余读盘和子进程调用
#### Scenario: 验证写锁透传、无协调器等待缓存、取消进程复用与交付批量忽略检查
- WHEN 检查 `withTaskWriteLock`、`waitRun`、`cancelRun`、`delivery.ts` 及相关测试（`test/run-control.test.mjs`、`test/delivery.test.mjs`、`test/run-prepare.test.mjs`、`test/run-finish.test.mjs`）
- THEN 写入口持锁后不再重复 `readTask`、`waitRun` 在 `--step` 轮询期间不重复扫描历史 run、`cancelRun` 复用已抓取的进程表且运行中任务查询跳过 Worktree 扫描、`delivery.ts` 批量调用 `git check-ignore`，相关行为与测试全绿

### Requirement: 旧记录兼容分支、状态推进死代码与窗格环境清理收口
#### Scenario: 验证 worktreeEnabled 判定、progress 清理与 Antigravity 窗格环境隔离
- WHEN 检查 `worktreeEnabled` 判定点、`src/domain/progress.ts`、`src/infrastructure/process.ts` 及 `src/adapters/antigravity/execution.ts`
- THEN `run-prepare.ts` 与各读取点不再保留旧记录兜底，`countedRuns`/`resumableRun` 及冗余判断已移除，Antigravity 窗格与后台模式对宿主敏感变量（`MAIN_SESSION_KEYS`）的清理行为一致且有测试覆盖

### Requirement: 高风险核心链路全量验证通过
#### Scenario: 类型检查、构建、打包与全量测试全绿
- WHEN 运行 `npm run typecheck && npm run build && npm run pack:check && npm test`
- THEN 全部通过且 0 失败（含 `test/progress.test.mjs`、`test/run-control.test.mjs`、`test/run-execute.test.mjs`、`test/run-finish.test.mjs`、`test/delivery.test.mjs`、`test/antigravity.test.mjs`、`test/process.test.mjs`）

## 待澄清

## 相关资料

- `.knit/tasks/12-05-codebase-cleanup/design.md#批次-c` — 批次 C 改动清单与核对要点
- `src/application/run-prepare.ts` — 派发准备、循环导入与 `worktreeEnabled` 判定
- `src/application/run-control.ts` — 写锁、等待与取消进程控制
- `src/application/run-coordinator.ts` — 连续推进协调器
- `src/application/run-execute.ts` — 执行编排与恢复清理
- `src/application/run-finish.ts` — 结算逻辑
- `src/application/delivery.ts` — 交付预览与提交
- `src/domain/progress.ts` — 状态推进与死导出
- `src/adapters/antigravity/execution.ts` — Antigravity 窗格与后台环境清理

## 结果

已完成批次 C（40 个文件，新增 run-files.ts 与 run-lock.ts 叶子模块）并通过 Antigravity 独立审查（pass，0 修改）：8 个 application/run-* 模块解除全部运行时循环依赖（dist/ 全量 67 个模块 0 环），运行产物文件名收口至 RUN_FILES，适配器临时文件清理经 attemptFiles 声明；withTaskWriteLock 持锁透传 LoadedTask、waitRun 按最新 run.id 缓存无协调器结果、cancelRun 复用进程表与跳过 Worktree 扫描、delivery.ts 批量 ignoredPaths 消除逐文件 git check-ignore 循环；统一 existingTaskWorktree 清理旧记录兜底、删除 progress.ts 零引用导出及 process.ts 空壳 sameProcessStart、收口 Antigravity 窗格模式 executorEnv() 清理 MAIN_SESSION_KEYS。主终端全量验证：npm run typecheck、npm run build、npm run pack:check（91 文件 clean）与 npm test（752 项：742 通过、0 失败、10 跳过）全部通过。
