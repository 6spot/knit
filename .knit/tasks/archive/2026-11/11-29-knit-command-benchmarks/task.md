---
id: k-3232b85f1f31
title: 为 Knit 常用命令建立可复现的性能基准
status: cancelled
stage: null
verification: self
parent: k-ea7306655532
dependsOn: []
priority: P2
createdAt: 2026-11-29T12:36:39.144Z
---

## 目标与范围

提供一个可手动运行的 `npm run bench`，固定测量派发前检查多个依赖、未选任务时获取 Pi 上下文、归档列表取前五条这三个场景。维护者能在同一台机器上比较不同版本，分辨一次优化省掉的是文件读取、模块加载还是等待时间。

使用可重复生成的临时项目，每组使用新 Node 进程，分开采集耗时和带计数的样本，避免计数工具影响计时。报告 Node 版本、平台、数据规模、样本数及预热方式。派发场景用本地样本执行到依赖检查，基准可离线重跑。

## 完成条件

### Requirement: 一次命令生成可复查的三场景性能数据

#### Scenario: 从正常入口取得场景结果

- WHEN 在按仓库要求装好依赖的检出中运行 `npm run bench`
- THEN 报告逐项列出派发依赖检查、`context --json` 和 `task list --archive --limit 5` 的耗时中位数、P90、打开的任务文件次数和加载的项目模块数，并说明各计数的口径。
- AND 每个样本先核实预期结果或退出状态，初始化、构建和准备样本的时间单独处理。

#### Scenario: 别人能够复测

- WHEN 在同一环境按记录的命令再次运行，或以同一组数据比较两个版本
- THEN 场景、输入规模、参与统计的样本数和输出字段可对齐，临时样本不会改变项目现有任务或选择。

## 待澄清

## 相关资料

- `package.json` 和 `src/cli/knit.ts`。
- `test/run-prepare.test.mjs`、`test/context.test.mjs`、`test/task-lifecycle.test.mjs` 中有对应的行为用例。

## 结果

已取消：为一次性性能排查常驻维护 npm run bench 成本高于收益；防退化改用确定性单测，一次性对比用临时脚本记录
