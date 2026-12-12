---
id: k-c3bbabfd7706
title: 验收并全局安装含用量补记与中途提醒的新版 Knit
status: delivered
stage: null
workflow: feature
verification: self
parent: null
dependsOn: []
priority: P2
createdAt: 2026-12-12T08:17:17.552Z
---

## 目标与范围

用户授权「那就将最新版的提交归档，然后全局安装一下。」从本地 main 的 ff47a11 打包，更新本机当前 npm 全局前缀下的 Knit。保持现有包名和版本，保留项目定制，不刷新项目模板、不推送、不发布、不发起真实模型请求。

1. 分别在 Rex 和剥离 Rex 环境变量的 GNU Screen 普通终端验收，串行运行，避免同时重建 dist。检查发布包清单。
2. 验收通过后执行 `npm run pack:install`，核对全局入口、实际安装内容和项目工作流。若安装异常，保留原安装包供恢复，先核实 PATH 上的实际版本及内容。
3. 在本地归档安装和验收结果，告知 Pi 重启要求。

## 完成条件

- 两个终端各跑 `npm test`，均无失败，记录各自通过与跳过数及跳过原因。`npm run pack:check` 成功。
- `npm run pack:install` 成功，当前 PATH 上的 `knit` 指向目标包，版本与仓库一致，包内构建产物和模板与安装内容一致。
- `knit workflow validate --env` 通过，`knit standards list` 正确显示本项目的按需规范，核对 Pi 桥接路径。

## 待澄清

无。

## 相关资料

- `scripts/pack-install.mjs` — 核对打包安装步骤及入口校验。
- `scripts/pack-check.mjs` — 核对发布包范围。

## 结果

从 main 的 ff47a11 执行 npm run pack:install，更新本机 Node 26.3.0 下的全局 knit 0.1.0。Rex 与清除 REX_* 和 TERM_PROGRAM 的 GNU Screen 终端各跑 npm test，各 803 项、796 通过、0 失败、7 跳过，均因未配置 KNIT_TEST_CROSS_DEVICE_DIR。typecheck、lint（69 个文件）、pack:check 均通过。安装包 knit-0.1.0.tgz 的 SHA-256 为 611d0597a97673f8d654325d5d0c3ead0e2b3d63261e5c150d739898df877e47。包内 93 个文件与本地构建及全局安装内容逐个比对一致。已验证 PATH 上的 knit --version、--pi-bridge-path、桥接模块本地导入、workflow validate --env 和 standards list，按需规范识别正确。未改项目配置、未请求真实模型，已打开的 Pi 需重启加载新桥接。
