---
id: k-f29d6d49e548
title: 适配 Pi 1.8.0 执行者环境隔离
status: delivered
stage: null
verification: self
parent: k-2a89818c91ec
dependsOn: []
priority: P1
createdAt: 2026-12-03T13:02:15.092Z
---

## 目标与范围

适配 Pi 1.7.0 / 1.8.0 在环境变量与终端程序恢复协议上的两处变化：

1. **隔离 `OSC7577_TOKEN`（Pi 1.7.0 Program Resume Protocol）**：Pi 1.7.0 起，交互模式若在环境中检测到 `OSC7577_TOKEN`，会通过 OSC 7577 向终端（如 Rex）上报当前启动命令（含临时 `--extension .../pane-worker.js` 和 `--session-dir`）用于终端重启恢复。Knit 启动的执行者（尤其是 Rex 浮动窗格中的交互 Pi 执行者）属于一次性工作流执行，不应向 Rex 注册程序恢复命令。
   - 改动：将 `OSC7577_TOKEN` 加入 `MAIN_SESSION_KEYS`（覆盖后台 `executorEnv()` 与 Rex 窗格 `interactivePiCommand` 的 `/usr/bin/env -u ...`），确保执行者进程无法继承宿主终端的 `OSC7577_TOKEN`。
2. **清理已废弃的 `PI_TELEMETRY`（Pi 1.7.0 Breaking Change）**：Pi 1.7.0 已彻底移除安装遥测与 `PI_TELEMETRY` 环境变量。移除 `isolatedEnv` 与 `interactivePiCommand` 中不再起作用的 `PI_TELEMETRY=0`，并同步更新 `docs/research/REX-PANE.md` 中带 `PI_TELEMETRY=0` 的示例命令。

涉及模块：`src/infrastructure/process.ts`、`src/adapters/pi/runtime.ts`、`test/pi-runtime.test.mjs`、`docs/research/REX-PANE.md`。

范围外：
- 不改动 `PI_SKIP_VERSION_CHECK` 和 `PI_OFFLINE`（Pi 1.8.0 仍支持）。
- 不改动 Pi 主会话扩展桥接与 `pi.appendUsage()`（见独立子任务）。
- 不改动 Rex 窗格宿主 `src/adapters/rex/pane.ts` 的启动协议。

## 完成条件

- `executorEnv()`（及 `isolatedEnv()`）与 `interactivePiCommand()` 均移除/取消设置 `OSC7577_TOKEN`。
- `isolatedEnv()` 与 `interactivePiCommand()` 不再注入已废弃的 `PI_TELEMETRY`，且全仓库源码与活跃文档中无残留的 `PI_TELEMETRY=0` 失效配置。
- `test/pi-runtime.test.mjs` 更新并新增断言，验证 `OSC7577_TOKEN` 被隔离、`PI_TELEMETRY` 不再注入。
- `npm run typecheck`、`npm run build`、`node --test test/pi-runtime.test.mjs test/process.test.mjs test/run-pane.test.mjs` 通过；因改动共享底层 `src/infrastructure/process.ts`，补跑一次全量 `npm test` 通过。

## 待澄清

无。

## 相关资料

- `src/infrastructure/process.ts` — 核对 `MAIN_SESSION_KEYS` 与 `executorEnv()` 的环境剥离清单。
- `src/adapters/pi/runtime.ts` — 核对 `isolatedEnv()` 与 `interactivePiCommand()` 的环境变量构造。
- `test/pi-runtime.test.mjs` — 核对现有隔离环境变量与 Rex 窗格命令单元测试。
- `docs/research/REX-PANE.md` — 核对窗格命令示例中对 `PI_TELEMETRY=0` 的引用。

## 结果

Pi 后台执行者通过共享环境清理移除宿主的 OSC7577_TOKEN，Rex 交互窗格启动命令显式包含 -u OSC7577_TOKEN。两条路径均已移除 Knit 主动注入的 PI_TELEMETRY=0，窗格文档示例已同步。主会话核对了 4 个文件的实际差异与执行者的原始测试输出。类型检查、构建、git diff --check 通过，3 份定向测试共 66 项全过。Rex 环境复跑和清除 Rex 变量的独立伪终端全量运行各 714 项，均为 704 通过、10 跳过、0 失败。Rex 首轮统计 2 项失败，输出列出的失败断言为“Rex 关掉仍在执行命令的窗格时停止进程再结算”，预期提示“窗格关掉了”，实际为 null；两次后续全量运行均未重现，根因未确定。本项验证范围为执行者环境与启动参数，未实测重启 Rex 后的界面行为。
