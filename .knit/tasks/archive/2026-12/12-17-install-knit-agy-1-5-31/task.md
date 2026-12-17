---
id: k-b5d1af9b358b
title: 全局安装含 Antigravity 1.5.31 兼容修复的 Knit
status: delivered
stage: null
workflow: feature
verification: self
parent: null
dependsOn: []
priority: P1
createdAt: 2026-12-17T07:37:50.170Z
---

## 目标与范围

按用户“全部提交推送 然后全局安装”的明确授权，从当前 `main`（`936f2c5`，包含规范与角色模板同步、Antigravity 1.5.31 三处兼容修复及真机验收文档）执行 `npm run pack:install` 更新全局安装的 `knit 0.1.0`。

前置与范围边界：
- 发版前需具备 Rex 终端与普通终端两次全量 `npm test` 通过记录（同源码 Rex 终端已通过，本任务补跑普通终端全量 `npm test`）。
- 备份原有 `knit-0.1.0.tgz`（若存在）至 `.knit/.runtime/backups/` 留作回退依据。
- 本次授权针对本机全局安装，不向外部 npm 仓库发布，不重置项目工作流，不中断运行中的 Pi 会话（Pi 需重启后加载新版桥接）。

## 完成条件

- Rex 终端与普通终端全量 `npm test` 均通过（0 失败）。
- `npm run pack:install` 成功，全局入口 `knit --version` 返回 `0.1.0`，`npm run pack:check` 通过，安装产物与本地 `dist/` 关键修复模块一致。
- 本仓库运行 `knit workflow validate --env` 通过，配置与工作流文件未被意外改写。
- 将安装路径、版本、包校验与双终端验收结果记入本任务并交付推送。

## 待澄清

无。

## 相关资料

- `scripts/pack-install.mjs` — 核对打包、全局安装与入口校验流程。
- `scripts/pack-check.mjs` — 核对发布包文件白名单校验。

## 结果

按用户“全部提交推送 然后全局安装”授权，基于 main（936f2c5）完成全局安装。安装前在 Rex 终端与普通终端分别完成全量 npm test，两次均 822 项（815 通过、0 失败、7 跳过）。旧安装包已备份至 .knit/.runtime/backups/knit-before-1-5-31-install-20261217-153917/knit-0.1.0.tgz。npm run pack:install 成功，安装入口 /Users/me/.local/share/mise/installs/node/26.3.0/bin/knit（PATH 解析 /Users/me/.local/share/mise/installs/node/latest/bin/knit），版本号 0.1.0。npm run pack:check 通过（94 个文件，无禁止文件），全局安装目录中的 dist/adapters/antigravity/{isolation,execution,activity}.js 与 dist/application/init.js 与本地构建产物逐字节一致，本仓库 knit workflow validate --env 通过。未重启运行中的 Pi 会话（重启后加载新版桥接）。
