---
id: k-17b0ec9bcd52
title: 将 Pi 运行中的 Knit 任务提示改为输入框上方固定展示
status: delivered
stage: null
verification: self
parent: k-2a89818c91ec
dependsOn: []
priority: P1
createdAt: 2026-12-03T13:10:35.091Z
---

## 目标与范围

目前 Pi 主会话桥接通过 `ctx.ui?.setStatus?.("knit", ...)` 在底部 footer 展示运行中的 Knit 任务，但在实际交互会话（无论是否使用 Rex 终端）中用户几乎看不到提示，主会话结束当前轮进入空闲后难以直观感知后台或窗格里仍有执行者在运行。

本任务将 Pi 主会话中运行中 Knit 任务的提示迁移至 Pi 提供的输入框上方固定区域（`ctx.ui.setWidget`）：

1. **使用 `ctx.ui.setWidget("knit", ..., { placement: "aboveEditor" })` 固定在输入框上方**：
   - 在 `src/adapters/pi/bridge.ts` 中，当存在运行中的 Knit 任务（经 `knit_run`、`bash` 运行 `knit run start` 派发并处于等待中的任务，或会话重开后由已选任务上下文观察到的运行中任务）时，调用 `ctx.ui?.setWidget?.("knit", lines, { placement: "aboveEditor" })` 显示提示，无论在 Rex 终端还是非 Rex 终端都直接固定在输入框上方。
   - 不再同时写入底部 `ctx.ui.setStatus("knit", ...)`，避免输入框上方和底部状态栏重复显示两份；无运行中任务、任务结束/取消或 `session_shutdown` 时调用 `ctx.ui?.setWidget?.("knit", undefined)` 清除并停止刷新定时器。
   - 保留现有展示信息与定时刷新机制（单任务显示任务 ID、可用环节和已运行时长，多任务并发时汇总数量与各任务运行时长，每 15 秒刷新一次并 `.unref()` 定时器）；若宿主上下文不提供 `ctx.ui?.setWidget`（非交互/测试或旧上下文），静默跳过不报错。
2. **更新测试夹具、回归测试与设计文档**：
   - 更新 `test/helpers/bridge.mjs`、`test/bridge.test.mjs`、`test/bridge-run.test.mjs`，覆盖 `setWidget` 的显示、`placement: "aboveEditor"`、多任务并发、单任务结束/取消不误清其余任务、会话重开观察恢复、`session_shutdown` 清除及无 `setWidget` 降级。
   - 同步更新 `docs/design/DESIGN.md` 中关于 Pi 桥接运行中状态展示位置的说明。

涉及模块：`src/adapters/pi/bridge.ts`、`test/helpers/bridge.mjs`、`test/bridge.test.mjs`、`test/bridge-run.test.mjs`、`docs/design/DESIGN.md`。

范围外：
- 不改动任务派发、唤醒通知卡片（`[KNIT WAKE]`）或 Rex 窗格回退逻辑。
- 不接入 `pi.appendUsage()`（见独立后续子任务 `k-92969a32ec66`）。
- 不修改项目壳扩展模板 `assets/templates/pi/extensions/knit.ts`（`bridge.ts` 随安装包分发）。

## 完成条件

- 通过 `knit_run`（`action=start`）或 `bash` 运行 `knit run start` 成功派发后，`bridge.ts` 立即调用 `ctx.ui.setWidget("knit", <非空字符串数组>, { placement: "aboveEditor" })`，不再调用 `ctx.ui.setStatus`。
- 任务正常结束、失败或整批取消且无其他运行中任务后，以及 `session_shutdown` 时，调用 `ctx.ui.setWidget("knit", undefined)` 清除组件并停止定时刷新。
- 多任务并发时仅移除已结束/取消的任务，继续在输入框上方展示剩余运行中任务；会话重开后复用已选任务上下文恢复展示。
- 缺少 `ctx.ui` 或 `ctx.ui.setWidget` 时静默跳过、不抛异常，原有派发与唤醒行为不变。
- `docs/design/DESIGN.md` 已同步更新为输入框上方 `setWidget` 展示说明。
- `npm run typecheck`、`npm run build`、`node --test test/bridge.test.mjs test/bridge-run.test.mjs` 全部通过。

## 待澄清

无。

## 相关资料

- `src/adapters/pi/bridge.ts` — 核对当前 `Context["ui"]`、`refreshStatus`、`runningStatus`、`observedTask` 与 `session_shutdown` 的实现。
- `test/helpers/bridge.mjs`、`test/bridge.test.mjs`、`test/bridge-run.test.mjs` — 核对现有状态栏测试夹具与并发/恢复/清理用例。
- `docs/design/DESIGN.md` — 核对第 9 节 Pi 主会话桥接的状态提示描述。
- `.knit/tasks/archive/2026-11/11-29-pi-running-status-bar/task.md` — 核对原底部状态栏需求背景与边界约束。
- 本机 Pi 1.8.0 类型定义：`/Users/me/.pi/agent/install/releases/1.8.0/node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/types.d.ts`（`setWidget` 与 `ExtensionWidgetOptions`）。

## 结果

Pi 主会话在 knit_run 或 bash 成功派发任务后，使用 setWidget("knit", [提示文本], { placement: "aboveEditor" }) 在输入框上方展示运行提示，沿用每 15 秒刷新。桥接回归测试验证了并发任务分别结束或取消时保留其余任务、从已选任务恢复提示、最后一个任务结束及 session_shutdown 清除组件和定时器，以及宿主缺少 setWidget 时仍能派发和唤醒。设计说明已同步。主会话核对了 5 个文件的差异和原始测试统计。类型检查、构建、git diff --check 通过。两份定向测试共 44 项，41 通过、3 跳过、0 失败；全量 npm test 共 713 项，703 通过、10 跳过、0 失败。3 项针对 Pi 1.7.0 专用组件，另 7 项需要跨文件系统测试目录。此次以自动化核对组件调用，实际 Rex 和普通交互终端的显示留待实机复验。
