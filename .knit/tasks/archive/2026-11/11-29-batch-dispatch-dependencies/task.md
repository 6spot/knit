---
id: k-2b73b7242ff5
title: 批量查找派发前的任务依赖
status: cancelled
stage: null
verification: independent
parent: k-ea7306655532
dependsOn: []
priority: P1
createdAt: 2026-11-29T12:36:38.942Z
---

## 目标与范围

派发一个含多个依赖的任务时，按全部依赖 ID 一起查主检出的活动任务和归档，再按 `dependsOn` 的声明顺序核对交付及合并情况。复用任务存储层现有的多 ID 查找。

原评估回放了六个各有三个依赖的历史任务。逐个查找共打开 `task.md` 1,393 次，同一输入改用现有批量查找后为 495 次，降幅约 64%。两次查到的任务、状态和文件版本相同。这个比例是这组输入的观测值。

## 完成条件

### Requirement: 派发资格检查一次查找多个依赖

#### Scenario: 多依赖查询的读盘成本

- GIVEN 同一临时项目有多个分布在不同任务目录的依赖，包含已交付的归档任务
- WHEN 对相同输入通过派发准备入口比较改动前后的依赖检查
- THEN 各依赖的解析结果一致，记录显示批量方式比逐个查找打开更少的 `task.md`，并报告任务数、依赖数和前后次数。

#### Scenario: 可以派发与需要阻止的情况

- WHEN 检查零个或单个依赖、多个已满足依赖，以及混合了未交付、已取消、缺失或仅在未合并任务分支上的依赖的任务
- THEN 应放行的任务通过准备，应阻止的任务按原有顺序给出每个问题及适用的分支合并提示。
- AND 独立审查对照派发准备和 Worktree 相关测试核对这些结果。

## 待澄清

## 相关资料

- `src/application/run-prepare.ts` 和 `src/application/task-store.ts`。
- `test/run-prepare.test.mjs` 和 `test/deliver-worktree.test.mjs`。

## 结果

已取消：90.5% 任务不超过 1 个依赖，3 依赖查盘仅 1.68ms，优先级与独立审查投入产出比不匹配，暂不单独推进
