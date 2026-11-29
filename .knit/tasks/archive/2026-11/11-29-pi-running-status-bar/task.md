---
id: k-52550d8dd175
title: 在 Pi 底部状态栏显示运行中的 Knit 任务
status: delivered
stage: null
verification: self
parent: null
dependsOn: []
priority: P1
createdAt: 2026-11-29T13:32:02.964Z
---

## 目标与范围

在 Pi 主会话的底部状态栏（footer）持续展示当前正在执行的 Knit 任务状态。目前无论执行者跑在后台还是 Rex 最小化窗格中，派发后主会话结束当前轮即变空闲，Pi 底部没有任何执行中指示，用户难以一眼确认是否仍有任务在跑。

改动范围与思路：

- **使用 Pi 原生状态栏接口（`assets/templates/pi/extensions/knit.ts`）**：
  - Pi 1.7.0 的 `ExtensionContext` 在 `registerTool.execute` 与所有 `pi.on(...)` 回调（含 `tool_result`、`before_agent_start`、`turn_end`、`session_shutdown`）中均提供 `ctx.ui?.setStatus(key, text | undefined)`。
  - 统一使用固定键 `"knit"` 写入单行紧凑状态文本，无运行中任务或会话关闭时传入 `undefined` 清除；对缺少 `ctx.ui?.setStatus` 的非交互/测试上下文做可选链安全跳过。
- **展示内容与刷新机制**：
  - 覆盖所有经 `knit_run`（`action=start`）或 `bash` 运行 `knit run start` 成功派发且仍在等待中的任务（无论走 Rex 窗格还是后台执行）。
  - 单行格式简洁不撑爆状态栏：单任务显示任务标识（ID 或标题）、环节（若可从回执提取）与已运行时长（如 `Knit: 执行中 k-xxxx（1m）`）；多任务并发时汇总数量并列出当前任务（如 `Knit: 2 个任务执行中（k-xxxx 3m, k-yyyy <1m）`）。
  - 仅在存在运行中任务时启动定时器刷新已运行时长（对 timer 调用 `.unref()` 避免阻止进程退出）；所有任务结束/取消或 `session_shutdown` 时立即清除状态栏并 `clearInterval`。
- **同步与清理路径**：
  - 单个任务结束、失败或被取消（`knit_run` 或 `bash` `knit run cancel`）时立即重算并刷新状态栏，多任务并发下只移除已结束项，不会误清仍在跑的任务。
  - 会话重开/首次读取已选任务上下文时，若当前已选任务的 `blocks.status` 已显示 `正在跑:` 或 `正在启动:` 且不在本会话 `waiting` 中，直接复用已有上下文结果同步到状态栏，不额外新增 `knit task list` 子进程调用；任务结束后下一次上下文刷新清除。
- **测试夹具与文档**：
  - 扩展 `test/helpers/bridge.mjs` 使测试上下文可选择性提供并记录 `ctx.ui.setStatus` 调用；在 `test/bridge-run.test.mjs` / `test/bridge.test.mjs` 增加状态栏展示、多任务并发、取消/结束清除、会话关闭及无 UI 降级用例。
  - 仅使用 Node 内置模块和擦除类型后可直接运行的 TypeScript 写法，通过 `tsconfig.templates.json` 检查；同步更新 `docs/design/DESIGN.md` 的 Pi 桥接章节。

范围外：不做 Rex 窗格回退后台的显式 `notify` 告警（用户已明确决定）；不修改 CLI 执行器回退逻辑或 `.knit/config.json`；不改动本仓库生成的 `.pi/extensions/knit.ts` 副本。

前置顺序说明：`统一 Pi 唤醒通知卡的标题与正文（k-0d9a91dcae05）` 与 `缩短 Pi 未选任务时读取上下文的启动耗时（k-d0246494491e）` 目前均处于 `done` 且各自在未合并分支中修改了 `assets/templates/pi/extensions/knit.ts`，建议先完成它们的交付合并后再派发本任务（或登记 `dependsOn`），避免同一模板文件三方冲突。

## 完成条件

### Requirement: Pi 底部状态栏准确反映运行中的 Knit 任务

#### Scenario: 派发后持续显示状态，结束或取消后立即清除

- GIVEN 一个提供 `ctx.ui.setStatus` 的 Pi 主会话
- WHEN 通过 `knit_run`（`action=start`）或 `bash` 运行 `knit run start` 派发任务，随后任务正常结束、执行失败或被取消
- THEN 派发成功后立即通过 `ctx.ui.setStatus("knit", ...)` 显示非空的执行中状态（含任务标识与运行时长）；任务结束或取消且无其他运行中任务后，调用 `ctx.ui.setStatus("knit", undefined)` 清除状态并停止计时器。

#### Scenario: 多任务并发、无 UI 环境与会话关闭均行为正确

- GIVEN 同一 Pi 会话先后派发两个任务，或在缺少 `ctx.ui.setStatus` 的非交互/测试上下文中派发
- WHEN 第一个任务结束而第二个任务仍在运行，或会话触发 `session_shutdown`
- THEN 第一个任务结束后状态栏继续展示剩余运行中的任务而不会提前清空；`session_shutdown` 时清除状态并停止计时器；无 `ctx.ui` 环境不抛异常，原有唤醒通知与工具回执行为不变。

#### Scenario: 模板类型检查、回归测试与设计文档通过核对

- WHEN 运行 `npm run typecheck`、`npm run build` 及 `node --test test/bridge.test.mjs test/bridge-run.test.mjs`（含 `tsconfig.templates.json` 检查）
- THEN 全部通过，且 `docs/design/DESIGN.md` 已同步记录底部状态栏的展示与清除约定。

## 待澄清

## 相关资料

- `assets/templates/pi/extensions/knit.ts`（`knitBridge`、`trackRun`、`notifyWhenEnded`、`stopWaiting`、`tool_result`）
- `test/helpers/bridge.mjs`、`test/bridge.test.mjs`、`test/bridge-run.test.mjs`、`tsconfig.templates.json`
- `docs/design/DESIGN.md`（Pi 桥接章节）

## 结果

Pi 状态栏在工具或 Bash 成功派发后显示任务 ID、可用环节和已运行时长。并发任务单独计时，结束或整批取消时移除对应项，最后一项结束或会话关闭时清空并停止计时；会话重开后复用已选任务上下文恢复显示。已核对 5 个文件的改动、状态块的实际格式以及并发、取消、关闭和恢复用例。源码和模板类型检查、构建、44 项桥接回归通过；全量 npm test 共 703 项，696 通过，0 失败，7 项跨文件系统测试因缺少 KNIT_TEST_CROSS_DEVICE_DIR 跳过。未做交互式终端视觉验收。
