---
id: k-2a390dcd0ddb
title: 重构 Knit 项目升级机制与宿主薄壳桥接
status: delivered
stage: null
verification: self
parent: null
dependsOn: []
priority: P1
createdAt: 2026-11-29T13:59:10.913Z
---

## 目标与范围

根治 Knit 升级老项目时的两难问题：一方面 `knit init --force` 跳过 `.knit/config.json` 与 `.knit/.gitignore`，导致老项目既看不到新配置项又清不掉已废弃的旧字段；另一方面为了刷新宿主桥接运行 `knit init --force`，会把用户定制的 `.knit/workflow.yaml`、`.knit/agents/*.md` 以及 `.workbuddy`/`.qoder` 共享 `settings.json` 整文件冲掉；此外 Pi 桥接将约 700 行完整实现硬拷贝进项目仓库，升级全局 `knit` 后无法自动生效。

本主任务不直接产出代码，统筹以下两项可独立交付与验证的子任务，按文件所有权完成分层治理：

- P1 `新增 knit upgrade 与结构化合并升级并明确 init --force 语义（k-3d44d7859c03）`：依赖 `在项目配置中支持设置派发执行模式（auto 与 background）（k-7ca9e01270b3）`。新增独立命令 `knit upgrade` 安全升级已有项目并保留用户配置（更新纯 Knit 受管桥接、结构化合并 `.knit/config.json` / 共享 `settings.json` / `.knit/.gitignore`、保留 `workflow.yaml` 与角色文件并自动校验）；补齐 `assets/templates/config.json` 默认项展示；让 `knit init --force` 明确为“备份后重置全部模板（含 `config.json` 与 `.gitignore`）”。
- P1 `将 Pi 项目桥接收进安装包并改为薄转发壳（k-33133c358e51）`：依赖 `在 Pi 底部状态栏显示运行中的 Knit 任务（k-52550d8dd175）`。将 Pi 桥接正文收进 Knit 安装包（编译产出随包分发），项目内 `.pi/extensions/knit.ts` 简化为薄转发壳，实现全宿主升级全局 `knit` 后自动用上新逻辑。

范围外：不包含全局重装 `npm run pack:install` 与本仓库副本刷新（需在对应子任务交付后单独授权执行）。

## 完成条件

### Requirement: 两项升级与薄壳子任务均已交付并验证

#### Scenario: 核对两项子任务的交付结果与设计文档

- WHEN 汇总本轮升级架构改造结果
- THEN `新增 knit upgrade 与结构化合并升级并明确 init --force 语义（k-3d44d7859c03）` 与 `将 Pi 项目桥接收进安装包并改为薄转发壳（k-33133c358e51）` 均已完成交付并通过对应验收，且 `docs/design/DESIGN.md` 与 `AGENTS.md` 中的升级指引已同步更新。

## 待澄清

## 相关资料

- `src/application/init.ts`、`src/application/project-config.ts`、`src/contracts/host.ts`、`src/cli/knit.ts`、`src/cli/project.ts`
- `assets/templates/config.json`、`assets/templates/pi/extensions/knit.ts`
- `docs/design/DESIGN.md`（§10）、`AGENTS.md`

## 结果

已核对全部两个直属子任务的归档和交付提交，两项均为 delivered，提交均已进入 origin/main。

- [新增 knit upgrade 与结构化合并升级并明确 init --force 语义（k-3d44d7859c03）](../11-29-knit-upgrade-and-config-merge/task.md) 在 `3e09e5b` 交付。归档记录覆盖保留定制的升级、写前备份和强制恢复，独立卷全量测试 695 项全部通过。
- [将 Pi 项目桥接收进安装包并改为薄转发壳（k-33133c358e51）](../11-29-pi-thin-bridge-wrapper/task.md) 在 `a3def11` 交付。真实 npm 包经 Pi 1.7.0 从符号链接和包装脚本均可加载。全量测试 697 项通过、0 项失败，7 项跨文件系统用例因缺少测试目录跳过。

已对照 `docs/design/DESIGN.md` 第 10 节补正 `AGENTS.md` 的 Pi 桥接源码入口、旧项目迁移命令和升级后重启的说明，核实源码与模板路径存在，`git diff --check` 通过。父任务的汇总验收条件已满足。
