---
id: k-9838bd0e8225
title: 全局重装 Knit（c956d7e，适配 AGY 1.5.25）
status: delivered
stage: null
workflow: feature
verification: self
parent: null
dependsOn: []
priority: P2
createdAt: 2026-12-05T13:38:14.202Z
---

## 目标与范围

「适配 Antigravity 1.5.25 的 PreToolUse fail-open 变更」（`k-da11c8fb7b57`）已交付并合并至 `main`（提交 `c956d7e`）。本任务按 `AGENTS.md` 的发版与全局安装要求，在主检出干净的 `c956d7e` 上完成 `pack:install` 前验收、全局重装 `knit` 安装包并核对安装产物与宿主校验。

用户已在主会话中明确授权安装与交付（原话：「同意，安装并授权，交付」），由主会话直接执行。

执行步骤：
1. 核对 `main` 位于 `c956d7e` 且无业务源码改动，运行 `npm run typecheck`、`npm run build`、`npm run pack:check`。
2. 在 Rex 终端环境与普通终端环境（无 `REX_*` 变量）各运行一次全量 `npm test`。
3. 全部通过后运行 `npm run pack:install` 更新全局 `knit` 安装包（mise Node 26.3.0）。
4. 核对已安装的 `dist/adapters/antigravity/client.js`、`broker.js` 与 `command-processes` 与本次构建产物逐字节一致，并运行 `knit workflow validate --env` 与 `agy plugin validate --strict .agents/plugins/knit`。

范围外：
- 不修改任何业务源码或模板（本次前置改动未变更宿主模板，无需 `knit upgrade`）。
- 不调用真实模型。

## 完成条件

- `npm run typecheck`、`npm run build`、`npm run pack:check` 均以退出码 `0` 通过。
- Rex 终端与普通终端两次全量 `npm test` 均无失败项。
- `npm run pack:install` 成功安装至全局位置，安装目录内的 `client.js`、`broker.js`、`command-processes` 与本地构建产物 SHA-256 一致。
- 安装后运行 `knit workflow validate --env` 和 `agy plugin validate --strict .agents/plugins/knit` 均通过。

## 待澄清

无。

## 相关资料

- `AGENTS.md` — 核对全局安装单独成任务、提前授权及双终端全量 `npm test` 的验收要求。
- `package.json` — 核对 `typecheck`、`build`、`pack:check`、`pack:install` 脚本定义。

## 结果

基于 main 提交 c956d7e 完成发版前验收与全局重装。Node v26.3.0 下 npm run typecheck、npm run build、npm run pack:check（91 个文件）均通过。Rex 终端与普通终端（剥离 REX_* 变量的 PTY）各运行一次全量 npm test，两次均 754 项：744 通过、0 失败、10 跳过。npm run pack:install 成功安装 knit 0.1.0 至 /Users/me/.local/share/mise/installs/node/26.3.0/lib/node_modules/knit，安装后的 client.js（96242089...）、broker.js（8053d3a6...）和 command-processes（92af0fbf...）与本地 dist/ 构建产物 SHA-256 逐字节一致。安装后 knit workflow validate --env 与 agy plugin validate --strict .agents/plugins/knit 均通过。本次未变更模板，无需运行 knit upgrade。
