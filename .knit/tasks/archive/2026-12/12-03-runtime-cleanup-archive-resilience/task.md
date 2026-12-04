---
id: k-f699ef5f336e
title: 改进交付后过期运行目录清理，避免被历史归档阻塞
status: delivered
stage: null
verification: independent
parent: null
dependsOn: []
priority: P2
createdAt: 2026-12-03T13:27:22.826Z
---

## 目标与范围

交付成功后，[delivery.ts](../../../src/application/delivery.ts) 会调用 [runtime-cleanup.ts](../../../src/application/runtime-cleanup.ts) 自动清理 `.knit/.runtime/runs/` 中超过 `runtime.retainDays`（默认 14 天）的过期运行目录。现行实现为了正向证明过期目录唯一归属某个已归档任务，会扫描 `taskDirectories(root, "all")`（包含 `.knit/tasks/archive/` 全部历史归档）并用最新严格 schema（`parseTaskRecord`）校验每一份历史 `record.json`。历史归档一旦缺少新版本字段，清理便直接抛错中断，导致过期目录永远无法删除并在之后每次交付时反复告警。

本任务将 `.knit/.runtime/runs/` 的过期清理改为**只基于活跃任务保护名单**，彻底停止扫描 `.knit/tasks/archive/`：

1. **彻底不扫描 `.knit/tasks/archive/`**：
   - 清理 `.knit/.runtime/runs/` 时，不再访问或读取 `.knit/tasks/archive/` 下的任何 `record.json` 或 `task.md`（历史归档缺字段、损坏或不存在归档目录，均不阻塞清理也不产生告警）。
2. **以活跃任务 + 本次任务 + 存活进程作为保护边界**：
   - 保持“交付成功后自动按 `runtime.retainDays` 清理”的触发时机（`0` 或 `null` 关闭清理；仅在 Git 主检出或非 Git 项目执行；预览、拒绝和撤回均跳过）。
   - 扫描 `.knit/tasks/` 顶层的**活跃任务**（`taskDirectories(root, "active")`）的 `record.json`，收集全部活跃任务引用的 `runId`，合并本次交付任务的 `currentRuns` 作为受保护集合。
   - 若某个**活跃任务**的 `record.json` 损坏或无法解析，保守中止本次 `runs/` 删除并在 `warnings` 中报告原因，交付结果保持 `delivered` 且退出码为 0。
   - `.knit/.runtime/runs/` 下的普通直接子目录（跳过符号链接，检查 `runs/` 本身无符号链接）：只要**不在受保护集合中**、**超过 `retainDays` 未修改**、且其 `worker.json` / `pane.json` 中**无存活进程**（含已归档历史任务的运行目录及不再被任何活跃任务引用的孤儿运行目录），即直接删除并计入 `removed`。
   - 超期判断需防止“子目录本身 `mtime` 旧但内部文件（如 `report.md`、`worker.log`、`session/`）近期写入过”导致的误删：超期条件应以目录树内最新修改时间（或递归核对条目 `mtime`）均早于 `cutoff` 为准。
3. **保留其余清理与同步文档测试**：
   - `host-sessions/` 和顶层 `k-*.lock` 的清理逻辑保持不变。
   - 同步更新 `docs/design/DESIGN.md` 第 8.2 节步骤 7（及第 3 节 `runtime.retainDays` 相应表述），明确 `runs/` 清理只核对活跃任务与存活进程、不扫描 `archive/`，并覆盖孤儿超期目录回收与活跃任务记录损坏保守跳过规则。
   - 同步更新 `test/deliver.test.mjs` 中的过期清理测试。

涉及模块：`src/application/runtime-cleanup.ts`、`test/deliver.test.mjs`、`docs/design/DESIGN.md`。

范围外：
- 不新增独立的手工清理命令（如 `knit gc`）。
- 不修改 `.knit/tasks/archive/` 下已有历史归档文件。
- 不改变 `host-sessions/` 与 `k-*.lock` 的清理策略。

## 完成条件

### Requirement: 过期运行目录清理不依赖历史归档
交付后清理 `.knit/.runtime/runs/` 时，彻底停止访问 `.knit/tasks/archive/`。

#### Scenario: 历史归档存在旧版或损坏记录时不阻塞清理
- GIVEN `.knit/tasks/archive/` 下存在缺少新字段或 JSON 损坏的历史任务 `record.json`，且 `.knit/.runtime/runs/` 中存在超期且未受保护的运行目录
- WHEN 在主检出或非 Git 项目成功交付任务
- THEN 清理过程零次读取 `.knit/tasks/archive/` 下的任何文件
- AND 超期运行目录被删除并计入 `removed`，`warnings` 为空

#### Scenario: 归档目录不存在时仍清理超期孤儿运行目录
- GIVEN 项目中尚不存在 `.knit/tasks/archive/`，且 `.knit/.runtime/runs/` 中存在超期、无存活进程的孤儿运行目录
- WHEN 执行过期运行目录清理
- THEN 该超期孤儿目录被删除并计入 `removed`，`warnings` 为空

### Requirement: 按活跃任务保护边界、目录树修改时间与存活进程决定清理范围
仅删除不在保护名单中、目录树整体已超期且无存活进程的普通直接子目录。

#### Scenario: 回收已归档与孤儿超期目录并保留受保护目录
- GIVEN `.knit/.runtime/runs/` 中同时包含已归档任务的超期目录、无主超期孤儿目录、本次交付任务的超期目录、活跃任务引用的超期目录、未超期目录、符号链接，以及 `worker.json` 或 `pane.json` 对应进程仍存活的超期目录
- WHEN 先执行交付预览或触发交付拒绝，再以有效授权成功交付任务
- THEN 预览和拒绝时不删除任何运行目录
- AND 成功交付后仅删除已归档任务的超期目录与无主超期孤儿目录，`removed` 与实际删除数量一致
- AND 本次交付任务目录、活跃任务引用目录、未超期目录、符号链接及存活进程目录均被保留

#### Scenario: 目录自身陈旧但内部文件近期有写入时保留目录
- GIVEN `.knit/.runtime/runs/` 下某个未受保护目录自身的 `mtime` 早于 `cutoff`，但其内部文件或子目录（如 `report.md`、`worker.log`、`session/` 内文件）的 `mtime` 晚于 `cutoff`
- WHEN 执行过期运行目录清理
- THEN 该目录被保留，不计入 `removed`

#### Scenario: 活跃任务记录损坏时保守跳过运行目录清理
- GIVEN 某个活跃任务的 `record.json` 损坏或无法解析，同时 `.knit/.runtime/runs/` 中存在超期运行目录
- WHEN 成功交付另一个已完成任务
- THEN 交付结果为 `delivered` 且退出码为 0
- AND 所有 `.knit/.runtime/runs/` 目录均被保留，并在 `warnings` 中报告损坏的活跃任务记录原因

### Requirement: 保留原有开关、检出边界与其余运行时清理行为
不改变 `runtime.retainDays` 开关、主检出核验以及 `host-sessions/`、`k-*.lock` 的清理规则。

#### Scenario: 关闭保留期或无法确认主检出时保守处理，其余清理保持正常
- GIVEN 配置了 `runtime.retainDays` 为 `0` 或 `null`、或 Git 主检出无法确认、或存在超期的 `host-sessions/` 与顶层 `k-*.lock`
- WHEN 交付成功触发运行时清理
- THEN `retainDays` 为 `0` 或 `null` 时跳过清理；无法确认 Git 主检出时保留目录并写入告警；正常主检出或非 Git 项目仍按原规则清理 `host-sessions/` 与顶层 `k-*.lock`

验收检查：
- `docs/design/DESIGN.md` 第 8.2 节步骤 7（及第 3 节 `runtime.retainDays` 相应表述）已同步更新。
- `npm run typecheck`、`npm run build` 和全量 `npm test` 全部通过（涉及交付后文件删除边界，须跑全量测试并由独立审查者复核）。

## 待澄清

无。

## 相关资料

- `src/application/runtime-cleanup.ts` — 核对 `cleanArchivedRuns`、`cleanTaskLocks` 与 `expiredRunIds` 的现行清理与安全防护逻辑。
- `src/application/delivery.ts` — 核对交付成功后调用 `cleanArchivedRuns` 的入参及输出处理。
- `docs/design/DESIGN.md` — 核对第 3 节 `runtime.retainDays` 与第 8.2 节步骤 7 的现行设计约定。
- `test/deliver.test.mjs` — 核对现有 `cleanArchivedRuns` 与交付后清理的回归测试用例。

## 结果

已将交付后 .knit/.runtime/runs/ 过期清理改为基于活跃任务与本次任务保护名单，彻底停止扫描 .knit/tasks/archive/，按整棵目录树修改时间（lstatSync 递归检查，不跟随符号链接）与存活进程判定清理边界，活跃任务记录损坏时保守保留全部 runs/ 并报告告警。改动文件：src/application/runtime-cleanup.ts、docs/design/DESIGN.md、test/deliver.test.mjs、test/deliver-worktree.test.mjs。验证：实现者（r-22faf7808713）在 Worktree 跑通 npm run typecheck、npm run build 及全量 npm test（730 项中 720 项通过、10 项条件跳过、0 项失败）；独立审查者（r-2e04a816d950，antigravity）逐项复核 6 个场景及边界用例（node --test test/deliver.test.mjs test/deliver-worktree.test.mjs 73/80 通过、7 项跨卷跳过、0 失败；审查沙箱内全量测试仅 7 个依赖非沙箱环境的无关文件受限），结论 pass。
