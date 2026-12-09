---
id: k-74ddf3a3d8c2
title: 全局安装新版 Knit 并完成发版前验收
status: delivered
stage: null
workflow: feature
verification: self
parent: null
dependsOn: []
priority: P2
createdAt: 2026-12-09T06:17:14.605Z
---

## 目标与范围

已获用户明确授权（2026-12-09 用户指令「全局安装」），将当前主检出 `HEAD`（提交 `ad26a65`，包含 `PiAgentRuntime` `thinkingLevel` 重置修复、`scripts/lint-code.mjs` + `test/architecture.test.mjs`、热路径精简与内置 `engineering.md` 按需化）打包并安装到本机全局 `knit`，按 `AGENTS.md` 发版前验收要求完成 Rex 终端与普通终端双环境全量测试及安装后核验。

范围边界：
- **范围内**：在 Rex 终端与脱离 Rex 环境的普通终端各核验一次全量 `npm test`；运行 `npm run pack:check` 与 `npm run pack:install` 更新全局安装版；使用全局 `PATH` 上的 `knit` 核验 `--version`、`knit standards list`、`knit workflow validate --env`；不改业务源码，不在本任务擅自运行 `knit init --force`（如后续需同步本仓库宿主模板另行决定）。
- **范围外**：不发布到远端 npm 仓库，不推送 Git 远端分支。

## 完成条件

- Rex 终端（已于同代码基线完成 769 项：759 通过、10 跳过、0 失败）与普通终端（剥离 `REX_*` / `TERM_PROGRAM` 环境变量）全量 `npm test` 均 0 失败通过。
- `npm run pack:check` 与 `npm run pack:install` 均退出码 `0`。
- 全局 `PATH` 上的 `knit --version` 输出 `0.1.0`，`knit standards list` 显示 `knit:standards/engineering.md` 为 `按需引用`，`knit workflow validate --env` 通过。
- 仓库工作区除本任务目录外无残留临时包文件或未跟踪产物（核对 `git status --short`）。

交付形式：
- 完成后登记结果并请用户确认是否将任务归档提交（或按需顺手更新 `docs/VALIDATION.md`）。

## 待澄清

无。

## 相关资料

- `scripts/pack-install.mjs` — 查看全局打包与安装脚本行为
- `scripts/pack-check.mjs` — 查看发布白名单与包内容核验项

## 结果

已完成发版前双环境全量验收与本机全局安装（基线提交 ad26a65）：Rex 终端与普通终端（剥离 REX_*/TERM_PROGRAM）全量 npm test 各 769 项均 759 通过、10 跳过、0 失败；npm run pack:check 通过（91 个文件，scripts/ 未入包）；npm run pack:install 成功安装 knit 0.1.0 至 /Users/me/.local/share/mise/installs/node/26.3.0/bin/knit；全局 PATH 上验证 knit --version=0.1.0、knit standards list 显示 knit:standards/engineering.md 为按需引用、knit workflow validate --env 派发环境就绪。
