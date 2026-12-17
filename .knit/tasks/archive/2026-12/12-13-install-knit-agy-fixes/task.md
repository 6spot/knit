---
id: k-c0d1a4fba420
title: 全局安装含 Antigravity 窗格与错误修复的 Knit
status: delivered
stage: null
workflow: feature
verification: self
parent: null
dependsOn: []
priority: P1
createdAt: 2026-12-13T01:41:25.547Z
---

## 目标与范围

用户明确要求“现在就全局安装”。在 Knit 主检出用 `npm run pack:install` 将 `main` 的 `c914d30` 安装到当前 npm 全局位置，让新启动的命令及 Pi 会话使用 `a1875f8` 的 Rex 窗格提交修复与 `8b4b2d8` 的服务错误处理。版本号仍为 `0.1.0`，用安装产物核对更新。

复用同一代码已完成的普通终端与 Rex 全量验证。保留旧包作为回退依据，不重置工作流，不改动 InvisKey 配置，不中断已有 Pi 会话，不调用真实模型。此次授权针对全局安装，不含远端发布。

## 完成条件

- 全局安装命令成功，全局 CLI 和 Pi 桥接在 Knit 及 InvisKey 下均指向本次安装。对比安装包、构建目录和已安装的修复模块，核对版本与执行权限。
- 两个项目工作流校验通过，配置、工作流和扩展文件校验值不变。说明现有 Pi 会话的生效边界及未核实项。
- 把结果记回本任务。若安装失败，记录原始错误和旧包位置，检查原入口是否仍可用。

## 待澄清

## 相关资料

- `scripts/pack-install.mjs` 核对打包、全局安装和入口选择。
- `.knit/tasks/archive/2026-12/12-13-agy-pane-and-errors/research/observations.md#合并后验收` 核对同一代码的双终端测试及真实模型验证边界。

## 结果

按用户“现在就全局安装”的授权，从 main 的 c914d30 执行 npm run pack:install 成功。当前全局入口 /Users/me/.local/share/mise/installs/node/26.3.0/bin/knit，版本号仍为 0.1.0。包内 94 个文件均与全局安装、构建产物逐字节一致，含 71 个编译文件、21 个受跟踪资产、README 和 package.json。旧包备份在 .knit/.runtime/backups/knit-before-agy-install.3qhIYHBm/knit-0.1.0.tgz。node scripts/pack-check.mjs、入口权限、安装版 Rex 提交与 AGY 模块加载、模拟 403 原始错误传递均通过。Knit 与 InvisKey 的 knit workflow validate --env 均通过，两个目录均解析到本次安装的 CLI 和 Pi 桥接，桥接导入成功。两个项目配置、工作流及扩展哈希未变，run.mode 均为 auto。复用相同代码已完成的普通终端和 Rex 环境全量验收，每种环境 815 通过、0 失败、7 项跨文件系统测试跳过。未重启运行中的 Pi，会话重启后加载新桥接。未调用真实模型验收。
