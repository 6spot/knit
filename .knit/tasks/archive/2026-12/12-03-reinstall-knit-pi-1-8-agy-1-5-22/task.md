---
id: k-322c497ff191
title: 全局重装 Knit 并同步本仓库宿主插件
status: delivered
stage: null
verification: self
parent: k-2a89818c91ec
dependsOn:
  - k-75ecab922fdb
  - k-80dd7abad33b
  - k-f29d6d49e548
  - k-17b0ec9bcd52
  - k-23c9de01f307
  - k-92969a32ec66
priority: P2
createdAt: 2026-12-03T13:02:41.072Z
---

## 目标与范围

在前置适配子任务（`k-75ecab922fdb`、`k-80dd7abad33b`、`k-f29d6d49e548`、`k-17b0ec9bcd52`、`k-23c9de01f307`、`k-92969a32ec66`）全部完成并合并至 `main` 后，完成发版/重装前验收、全局重装 `knit` 安装包并核对本仓库宿主插件状态，使主会话 Pi（加载安装包内的 `bridge.js`）与 Antigravity CLI 运行最新版本。

**执行环境与授权**：用户已单独授权「从干净的 edde044 验收并全局重装」。用指向 `main` 提交 `edde044` 的干净检出执行源码验收和 `npm run pack:install`，安装到当前 mise Node 26.3.0 的 npm 全局位置。安装后的宿主副本在项目主检出核对。测试或打包验收失败时停在安装前，记录具体结果。

主要工作：
1. 在上述已交付提交的干净检出上执行 `npm run typecheck`、`npm run build`、`npm run pack:check`。
2. 按 `AGENTS.md` 要求，作为 `pack:install` 前验收，在 **Rex 终端** 与 **普通终端** 各跑一次全量 `npm test`（若执行环境不在 Rex 内，如实说明并在待验证项记清）。
3. 取得用户明确授权后运行 `npm run pack:install`，确认全局 `knit` 已更新至最新构建产物（含 `dist/adapters/antigravity/command-processes` 与最新 `bridge.js`）。
4. 在主检出运行 `knit upgrade`（如有模板差异）并复核 `.agents/plugins/knit/plugin.json` 与 `agy plugin validate .agents/plugins/knit --strict` 结果。

范围外：
- 不在此任务中调用真实模型验收（真实模型验收见独立后续子任务 `k-e1930aa96532`）。
- 不修改业务逻辑代码；若测试发现回归，停止安装并报告问题。

## 完成条件

- 前置 6 个子任务均已合并进 `main`，验收与打包检出从 `edde044` 建立且受 Git 管理的内容干净。
- `npm run typecheck`、`npm run build`、`npm run pack:check` 全部通过。
- 普通终端与 Rex 终端全量 `npm test` 通过（环境不可用时明确记录）。
- 在取得用户明确授权后成功运行 `npm run pack:install`，`knit --version` 与 `knit --pi-bridge-path` 指向新安装包，且 `agy plugin validate .agents/plugins/knit --strict` 通过无 warning。
- 提醒用户在 Pi 主会话中重启 Pi 以加载新版 `bridge.js`。

## 待澄清

无。

## 相关资料

- `AGENTS.md` — 核对全局安装单独授权规则，以及 `pack:install` 前 Rex 终端与普通终端双跑全量 `npm test` 的验收要求。
- `scripts/pack-check.mjs` 与 `scripts/pack-install.mjs` — 核对打包检查与全局安装脚本行为。
- `package.json` — 核对 `build`、`pack:check`、`pack:install` 脚本定义。

## 结果

2026-12-04 在干净提交 edde044d4c93399e5200ba6755e91d092724927d 完成发版前验收和全局重装。已核对前六项交付提交均为该提交的祖先。Node 26.3.0、npm 11.16.0 下，typecheck、build、pack:check 和 pack:install 的退出码均为 0。

macOS Terminal.app 与独立的 Rex 0.1.0-preview.25 窗格各运行一次完整 npm test。两次各 726 项，716 通过、10 跳过、0 失败，进程退出码均为 0。两次跳过的均为 3 项 Pi 1.7.0 专项与 7 项需要第二个可写文件系统的测试。

PATH 上 Knit 0.1.0 的 CLI 与 --pi-bridge-path 均解析到 mise Node 26.3.0 的全局安装。安装的 bridge.js、command-processes 与这次构建产物逐字节一致，SHA-256 分别为 5e1edc21706661e2f568ab721c87805ae0e3ce9b916d85d00e9cfe6994441850 和 92af0fbfae6921a0ef6df5ecf084b964dd6f959eca482f1ef633819fda6d4fb9，后者可执行。主检出的 Pi 扩展与 Antigravity 插件目录已与安装包模板一致，因此跳过 knit upgrade。Antigravity 1.5.22 插件严格校验退出 0，零警告，仅有缺少可选 logo 的 note。当前已打开的 Pi 主会话需要重启才能加载新版 bridge.js。

任务工作树受 Git 管理的内容干净。实现报告 .knit/.runtime/runs/r-7c41bc40fd6c/report.md，两份完整测试输出、终端环境、安装和插件校验日志位于 /private/tmp/knit-edde044-maNvRZ/。
