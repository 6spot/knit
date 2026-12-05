---
id: k-e5dc50fb3de0
title: 代码瘦身、去硬编码与核心链路性能优化
status: delivered
stage: null
workflow: feature
verification: self
parent: null
dependsOn: []
priority: P2
createdAt: 2026-12-05T07:26:27.857Z
---

## 目标与范围

对 Knit 当前源码（`src/` 与 `scripts/`）按风险分三批实施代码瘦身、硬编码收口、死代码清理与核心链路性能优化，不保留老项目历史兼容。

子任务清单（按依赖顺序串行交付）：
1. 清理脚本硬编码、死代码与跨模块重复工具（`k-dbe0c69dd646`，`refactor` / `independent`）
2. 拆分 Pi 桥接模块并精简工作流解析与环境预检（`k-b917e637b803`，`refactor` / `independent`，依赖 `k-dbe0c69dd646`）
3. 解除执行模块循环依赖、优化写锁等待取消与交付 IO 并清理旧兼容（`k-45200f21f9de`，`refactor` / `independent`，依赖 `k-b917e637b803`）

本主任务不直接改代码；明确保留的运行期安全与平台边界见 `design.md#后续复核的合理边界`，三批完成后再与用户逐项梳理。

## 完成条件

### Requirement: 三个重构子任务全部完成独立审查并交付
#### Scenario: 全部子任务归档且主分支构建测试全绿
- WHEN `k-dbe0c69dd646`、`k-b917e637b803`、`k-45200f21f9de` 均通过独立审查、交付并合并进 `main`
- THEN `npm run typecheck`、`npm run build`、`npm run pack:check` 与全量 `npm test` 全部通过，且设计中列出的保留边界未被误删

## 待澄清

## 相关资料

- `.knit/tasks/12-05-codebase-cleanup/design.md` — 三批优化明细与保留边界清单

## 结果

三个重构子任务均已完成独立审查并合并至 main：1）清理脚本硬编码、死代码与跨模块重复工具（k-dbe0c69dd646，ff7d858）；2）拆分 Pi 桥接模块并精简工作流解析与环境预检（k-b917e637b803，e500362）；3）解除执行模块循环依赖、优化写锁等待取消与交付 IO 并清理旧兼容（k-45200f21f9de，26caf14）。合并后 main 上 npm run typecheck、npm run build、npm run pack:check（91 文件 clean）全部通过，全量 npm test 在同代码树 26caf14 上 752 项中 742 通过、0 失败、10 跳过；设计中列出的保留运行期边界均未误动，已转入独立调研任务（k-40537c4607ec）待与用户逐项梳理。
