---
id: k-444fc00dd98f
title: 适配新版 Rex 仅提供 REX_BLOCK 的窗格派发
status: delivered
stage: null
verification: self
parent: null
dependsOn: []
priority: P1
createdAt: 2026-11-29T13:28:19.448Z
---

## 目标与范围

修复在 Rex `0.1.0-preview.25`（API revision 24）及更高版本中派发任务时无法打开 Rex 浮动窗格、静默回退到后台执行的问题。按项目决定，Rex 仍处于预览版阶段，**不保留对旧版 `REX_SESSION` 环境变量与旧调用写法的兼容**，统一切换到仅基于 `REX_BLOCK` 的新版协议。

新版 Rex 终端不再注入 `REX_SESSION`，只提供 `REX_BLOCK`（配合 `REX_SERVER`、`REX_BIN_DIR`、`TERM_PROGRAM=rex`），并由 `rex api call -s "$REX_BLOCK"` 与 `rex wait <blockId> -s "$REX_BLOCK"` 自动定位所属 session 并补全 `session_id`（已在本机 Rex `0.1.0-preview.25` 实测确认：`session.describe_block`、`session.new_layer`、`session.set_layer_state`、`session.close_layer`、`com.superlogical.terminal.shell` 选项及 `rex wait -s "$REX_BLOCK"` 均正常可用）。现行 `src/cli/run.ts` 同时要求 `REX_SESSION && REX_BLOCK`，导致新版 Rex 下 `paneHost` 直接为 `null`。

改动范围与思路：

- **窗格启用条件（`src/cli/run.ts`）**：移除对 `REX_SESSION` 的检查，只要环境变量存在 `REX_BLOCK` 即实例化 `RexPaneHost(process.env.REX_BLOCK)`；缺少 `REX_BLOCK` 时保持为 `null`（后台执行）。
- **Rex CLI 调用（`src/adapters/rex/pane.ts`）**：
  - `RexPaneHost` 构造函数简化为仅接收 `block: string`。
  - `api call` 改为 `rex --autostart=false api call -s <block> <method> <json>`（JSON 参数中不再附带 `session_id`，由 Rex CLI 按 `-s` 自动定位所属会话并补全）。
  - `waitClosed` 改为 `rex --autostart=false wait <pane.blockId> -s <block>`。
- **测试与夹具**：更新 `test/helpers/fake-rex.mjs`、`test/run-pane.test.mjs`、`test/antigravity.test.mjs`、`test/helpers/cli.mjs`，全面切换至仅依赖 `REX_BLOCK` 和 `-s <block>` 的协议，移除旧版 `REX_SESSION` 断言与假定。
- **文档同步**：更新 `docs/design/DESIGN.md` 第 7.2 节与 `docs/research/REX-PANE.md`，记录新版 Rex `0.1.0-preview.25` 仅依赖 `REX_BLOCK` 及 `-s "$REX_BLOCK"` 的调用约定。

范围外：不保留对旧版 `REX_SESSION` 的兼容；不包含全局重新安装 `npm run pack:install`（需单独授权）；不包含 Pi 主会话底部状态栏或 `.knit/config.json` 执行模式配置。

## 完成条件

### Requirement: 仅凭 REX_BLOCK 通过 Rex 浮动窗格执行

#### Scenario: 仅设置 REX_BLOCK 时正常打开、等待并关闭浮动窗格

- GIVEN 运行环境中仅设置了 `REX_BLOCK`（未设置 `REX_SESSION`）
- WHEN 通过 `knit run worker` 派发支持窗格执行的执行者
- THEN `RexPaneHost` 被正常启用，所有 `rex api call` 与 `rex wait` 均携带 `-s <REX_BLOCK>` 且 JSON 参数不再要求手工传 `session_id`，成功打开并最小化浮动窗格、等待关闭并在退出时清理窗格。

#### Scenario: 未设置 REX_BLOCK 时回退后台执行

- GIVEN 运行环境中未设置 `REX_BLOCK`（即使存在遗留的 `REX_SESSION`）
- WHEN 执行派发
- THEN `paneHost` 为 `null`，直接按既有约定走后台执行，不调用 `rex`。

#### Scenario: 双终端全量回归与文档核对通过

- WHEN 运行 `npm run typecheck`、`npm run build`，并在 Rex 终端与普通（非 Rex）终端分别运行一次全量 `npm test`
- THEN 类型检查、构建与双环境全量测试全部通过，且 `docs/design/DESIGN.md` 与 `docs/research/REX-PANE.md` 已同步更新。

## 待澄清

## 相关资料

- `src/cli/run.ts`、`src/adapters/rex/pane.ts`
- `test/helpers/fake-rex.mjs`、`test/run-pane.test.mjs`、`test/antigravity.test.mjs`、`test/helpers/cli.mjs`
- `docs/design/DESIGN.md`（§7.2）、`docs/research/REX-PANE.md`

## 结果

worker 仅在 REX_BLOCK 非空时启用 Rex 窗格，API 与 wait 均按主块选择会话。真实 Rex 0.1.0-preview.25 使用测试 Pi 完成窗格创建、最小化、执行报告和关闭；仅遗留 REX_SESSION 时后台执行且无 Rex 调用。类型检查、构建、定向测试 111/111 和差异检查通过。真实 Rex 与清除 Rex 环境的 Apple Terminal 最终全量测试均 685/685，零跳过。一次先前 Rex 回归在 Antigravity 关窗夹具读到空层目录，单文件 75/75 与全量复验均通过，原因未确认。设计和实测文档已更新。
