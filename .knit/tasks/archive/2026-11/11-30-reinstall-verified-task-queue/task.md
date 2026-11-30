---
id: k-6f3596a9f506
title: 从已推送的 main 全局重装并验收两项任务改动
status: delivered
stage: null
verification: self
parent: null
dependsOn:
  - k-2426f4e637f5
  - k-b0887d8d3951
priority: P2
createdAt: 2026-11-30T00:55:00.387Z
---

## 目标与范围

两项依赖的源码变更各自通过审查并推送至 `origin/main` 后，从对应提交的干净检出运行 `npm run pack:install`，将新版 Knit 重装到本机 npm 默认全局位置。用户已授权开发、提交、推送及全部开发完成后的全局重装。使用独立检出以保留主工作区已有编辑。

## 完成条件

### Requirement: 从已推送的源码构建并验证全局入口

#### Scenario: 重装前验证提交与打包

- GIVEN 两项依赖均已交付，记录包含两项实现的远端 `main` 提交
- WHEN 在该提交运行 `npm run pack:check`，在 Rex 与普通终端分别运行全量 `npm test`
- THEN 打包检查通过，记录两个终端的测试结果及跨文件系统用例的执行情况。

#### Scenario: 从默认 PATH 验收安装结果

- WHEN 在同一提交运行 `npm run pack:install` 并调用默认 `PATH` 中的 `knit`
- THEN 校验安装入口、版本及构建内容，在临时项目中验证非空授权说明写入交付记录、最后一个子任务归档后显示父任务提示，并将验收结果写入本任务。用户的授权涵盖验收记录的归档、提交与推送。

## 待澄清

## 相关资料

- `AGENTS.md`、`package.json`、`scripts/pack-install.mjs`、`test/deliver-worktree.test.mjs`
- `docs/design/DESIGN.md`、`assets/standards/delivery.md`

## 结果

从 origin/main 上含两项已推送改动的 eafec9cbe6acaecdbd105d2f2df567dfd0d048fb（含前一项 59b9795）独立干净检出执行。npm run pack:check 通过。Rex 交互终端（有 REX_BLOCK）全量 npm test 为 702/702，Apple Terminal 交互终端（无 REX_*）为 702/702，每轮均 0 失败、0 跳过。两轮均使用独立挂载卷，跨文件系统交付、拒绝提交后撤回、部分复制或删除失败后的恢复均通过。测试卷已卸载。

同一检出执行 npm run pack:install，已重装到默认 npm 全局位置。command -v knit 为 /Users/me/.local/share/mise/installs/node/latest/bin/knit，解析到 /Users/me/.local/share/mise/installs/node/26.3.0/lib/node_modules/knit/dist/cli/knit.js，knit --version 为 0.1.0。逐文件 SHA-256 核对 79/79 一致（dist 59、assets 18、package.json 与 README.md）。用默认 PATH 中的 knit 初始化临时 Pi 项目，实测交付工具接收选项确认的授权说明并写入归档记录，CLI 拒绝空白授权，预览保留任务原文。最后一个子任务交付或取消均显示含标题、ID 和状态的父任务提示，还有兄弟时无提示，父任务原文一致。主检出基线 13 个既有文件的内容逐个核对一致。
