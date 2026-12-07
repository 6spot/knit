---
id: k-3ad29f96d8cd
title: 优化 Pi 运行中任务提示的间距、动态标识与时间排版
status: delivered
stage: null
workflow: feature
verification: self
parent: null
dependsOn: []
priority: P2
createdAt: 2026-12-07T01:56:55.879Z
---

## 目标与范围

优化 Pi 主会话桥接在输入框上方展示的 Knit 运行中任务提示（`ctx.ui.setWidget("knit", ..., { placement: "aboveEditor" })`），解决当前提示紧贴输入框、缺少运行中动态标识，以及运行时间藏在括号内不够直观的问题。

### 已定做法

1. **改用 `setWidget` 组件工厂渲染并增加底部间距**：
   - Pi 1.8.0 的 `widgetContainerAbove` 仅在组件上方自带 1 行 `Spacer(1)`，下方紧贴输入框；且传入 `string[]` 时 `pi-tui` 的 `Text` 会忽略空字符串，无法通过空行元素加间距。
   - 将 `ctx.ui.setWidget("knit", ..., { placement: "aboveEditor" })` 改为传入组件工厂 `(tui, theme) => Component & { dispose?(): void }`：在文本渲染行之后追加 **1 行空行** `""`，使提示行与上方聊天内容和下方输入框各隔 1 行。
   - 在真实 Pi 环境中复用 `registerPiBridge` 传入的 `loadPiTui("@earendil-works/pi-tui")` 中的 `Text`（`paddingX = 1, paddingY = 0`）渲染文本行以保持与 Pi 一致的左缩进、中文宽度与换行；若 `loadPiTui` 不可用或加载失败（如脱离 Pi 环境的单元测试），平滑降级为轻量文本渲染（左侧 1 格缩进）+ 尾部空行，不影响正常调用。
2. **在最前面增加动态运行标识**：
   - 沿用 Pi 原生 `Loader` 的盲文旋转帧 `["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]`，默认 80ms 切换一帧，使用 `theme.fg("accent", frame)` 着色（无 `theme.fg` 时直接输出帧字符），与状态正文之间以一个空格分隔。
   - 组件通过 `setInterval(..., 80).unref()` 推进帧并调用 `tui.requestRender()` 触发局部重绘；在 `dispose()` 时必须清理该定时器。
   - 当同一 `ui` 上 widget 仍处于挂载状态时，每 15 秒的时长刷新或任务增减只更新组件内部文案并调用 `tui.requestRender()`，不重复调用 `setWidget` 重建组件，避免动画跳帧；若组件已被外部 `dispose()`（例如 Pi 重置 UI）且仍有运行中任务，下次刷新重新挂载。
   - 无运行中任务、最后一个任务结束/取消或 `session_shutdown` 时，调用 `ui.setWidget("knit", undefined)` 并停止刷新定时器（同时确保若本地持有组件引用则已释放，不泄漏定时器）。
3. **调整运行时间排版（拉到括号外）**：
   - 单任务去掉外层括号，统一改为 `· <duration>` 置于末尾：
     - 有环节时：`Knit: 执行中 <taskId> <stage> · <duration>`（例如加上动态标识后为 `⠋ Knit: 执行中 k-e6ca7b9c0262 实现 · 3m`；续派多环节时保持 `<stage> · 第 N 个环节`，如 `⠋ Knit: 执行中 k-e6ca7b9c0262 审查 · 第 2 个环节 · 3m`）。
     - 无环节时：`Knit: 执行中 <taskId> · <duration>`。
   - 多任务将运行时间拉到括号外面，展示当前运行中任务里最早开始（耗时最久）那个任务的时长，括号内仅保留任务 ID 列表：
     - 格式：`Knit: <N> 个任务执行中 · <maxDuration>（<taskId1>, <taskId2>, ...）`（例如加上动态标识后为 `⠋ Knit: 2 个任务执行中 · 3m（k-e6ca7b9c0262, k-a6239cb6d3b3）`）。
   - 时长口径保持现有规则：不足 1 分钟显示 `<1m`，满 1 分钟向下取整显示 `<M>m`；保持每 15 秒刷新（定时器 `.unref()`）。

### 范围与边界

- 改动模块：`src/adapters/pi/`（桥接入口、上下文类型和监控模块）、`test/helpers/bridge.mjs`、`test/bridge.test.mjs`、`test/bridge-run.test.mjs`、`docs/design/DESIGN.md`（同步运行提示展示说明）。
- 不修改项目壳模板 `assets/templates/pi/extensions/knit.ts`（已传入 `loadPiTui`，无需升级壳文件）。
- 保持原有降级与边界：缺少 `ctx.ui` 或 `ctx.ui.setWidget` 时静默跳过不抛异常；不调用底部 `setStatus`。
- 本任务不包含全局重装（`npm run pack:install`）和真实 Pi 终端目视验收（延后，由主会话在代码合入后另行安排）。
- 不修改受保护路径（`.knit/standards/`、`.knit/workflow.yaml`、`.knit/config.json`、角色文件），不提交也不切换分支。

## 完成条件

- Pi 桥接在有运行中 Knit 任务时，通过 `ctx.ui.setWidget("knit", factory, { placement: "aboveEditor" })` 挂载自定义组件：
  - 渲染结果首行以动态旋转标识（带 `theme.fg("accent", frame)` 着色）开头，紧跟新排版的状态文案，且末尾包含 1 行空行 `""` 与输入框分隔；
  - 单任务文案为 `Knit: 执行中 <taskId> <stage> · <duration>`（无 `stage` 时省略 `<stage>`），多任务文案为 `Knit: <N> 个任务执行中 · <maxDuration>（<id1>, <id2>, ...）`，其中 `<maxDuration>` 为当前运行任务中的最久耗时；
  - 定时推进动画帧并调用 `tui.requestRender()`，运行期间更新文案或分钟数时不重建组件；
  - 最后一个任务结束/取消、或 `session_shutdown` 时调用 `ctx.ui.setWidget("knit", undefined)`，且组件 `dispose()` 停止动画定时器、无残留定时器。
- 缺少 `ctx.ui` / `ctx.ui.setWidget` 或 `loadPiTui` 加载失败时，派发、唤醒与降级渲染均正常，不抛异常，且不调用 `setStatus`。
- `docs/design/DESIGN.md` 已同步更新 Pi 输入框上方运行提示的组件样式、动态标识与时间排版说明。
- 验证命令均通过且无新增失败：
  - `npm run typecheck`
  - `npm run build`
  - `node --test test/bridge.test.mjs test/bridge-run.test.mjs`
- 交付：所有改动留在任务工作树中待主会话复核与后续交付，不自行提交。

## 待澄清

无。

## 相关资料

- `docs/design/DESIGN.md`：核对 Pi 主会话运行中任务提示的现有设计描述并同步更新。
- `src/adapters/pi/bridge.ts`、`src/adapters/pi/bridge-context.ts`、`src/adapters/pi/bridge-monitor.ts`：现有 Pi 桥接与 `setWidget` 实现。
- `test/helpers/bridge.mjs`、`test/bridge.test.mjs`、`test/bridge-run.test.mjs`：现有 Pi 桥接与运行提示测试夹具及断言。

## 结果

将 Pi 运行中任务提示改用 setWidget 组件工厂挂载在输入框上方：最前增加 80ms 盲文旋转标识（accent 主题色），正文下方补 1 行空行拉开与输入框间距；单任务去括号改为末尾 · <duration>，多任务将最久时长拉到括号外（· <maxDuration>（id1, id2））；复用 pi-tui Text 并支持加载失败降级、原位更新、外部释放重挂与完整定时器清理；同步更新 docs/design/DESIGN.md 与桥接测试夹具及用例。验证：git diff --check、npm run typecheck、npm run build 通过；node --test test/bridge.test.mjs test/bridge-run.test.mjs（47 项：44 通过、3 跳过、0 失败）与全量 npm test（759 项：749 通过、10 跳过、0 失败）均通过。全局重装与真实 Pi 目视验收未包含在本任务内。
