---
id: k-ad7c8c030350
title: 从已交付的本地 main 全局重装并验证 Knit
status: delivered
stage: null
verification: self
parent: null
dependsOn:
  - k-3d44d7859c03
priority: P2
createdAt: 2026-11-29T14:40:09.794Z
---

## 目标与范围

前三项任务依次交付到本地 `main` 后，用该分支已提交的源码打包，重新安装到本机 npm 默认全局位置。用户已授权本地交付与全局重装。使用独立的干净检出，保留主工作区的未提交编辑。安装后用 `PATH` 中的 `knit` 在临时项目验证新版入口。

## 完成条件

### Requirement: 安装本地 main 的构建并从全局入口运行

#### Scenario: 安装前核对源码并完成双终端验收

- GIVEN 三项前置改动已合入本地 `main`，记录用于打包的提交
- WHEN 在该提交运行 `npm run pack:check`，并从真实 Rex 与清除 Rex 变量的普通 Apple Terminal 各执行全量 `npm test`
- THEN 打包检查通过，记录两次测试的环境、退出码、通过数、跳过和失败明细

#### Scenario: 重装后验证实际使用的 Knit

- WHEN 在同一提交运行 `npm run pack:install`，再从默认 `PATH` 运行 `knit`
- THEN 安装成功，记录全局可执行文件路径，核对 `knit --version` 与包版本。在临时项目验证 `knit init`、`run.mode` 的读取及 `knit upgrade` 保留用户自定义值。本仓库的未提交编辑保留。

## 待澄清

## 相关资料

- `AGENTS.md`、`package.json`、`scripts/pack-install.mjs`
- `docs/design/DESIGN.md`

## 结果

从包含三项源码改动的本地 main 提交 3e09e5b8b5a43f14717678a2dfa681c8e69837e4 的干净检出运行 npm run pack:check（78 个文件）与 npm run pack:install，已重装到 npm 默认全局位置。Rex（交互 TTY、REX_BLOCK 存在）最终全量 695/695，Apple Terminal（交互 TTY、无 REX_*）最终全量 695/695，各 0 失败、0 跳过，均使用独立测试卷。Apple Terminal 首轮 694/695，失败用例为 test/workspace.test.mjs 中归档修改、删除与非普通索引条目按实际内容结算，也兼容旧字节快照；单项复验通过，随后全量通过，首轮原因未确定。command -v knit 为 /Users/me/.local/share/mise/installs/node/latest/bin/knit，解析到 /Users/me/.local/share/mise/installs/node/26.3.0/lib/node_modules/knit/dist/cli/knit.js，版本 0.1.0。逐文件比对安装包的 58 个 dist 文件和 18 个 assets 文件均与构建一致。使用 PATH 中的 knit 在临时 WorkBuddy 项目验证 init、upgrade 保留自定义值/钩子/工作流/角色、可重复升级、run.mode=background 的读取与非法值校验、坏 JSON 拒绝及 init --force 备份恢复。主检出原有编辑已核对，测试卷已卸载。
