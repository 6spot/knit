---
id: k-2a89818c91ec
title: 适配 Pi 1.8.0 与 Antigravity 1.5.22
status: delivered
stage: null
verification: none
parent: null
dependsOn: []
priority: P1
createdAt: 2026-12-03T13:00:43.490Z
---

## 目标与范围

本机开发与运行环境已升级至 Pi 1.8.0（原验收基线 1.6.0）与 Antigravity CLI（`agy`）1.5.22（原验收基线 1.5.13）。本主任务统筹 Knit 对两款客户端新版本的适配修复、扩展增强与实机复验。

本任务是主任务，只记录方向、拆分清单与公共边界，本身不产出代码或文档改动。8 个子任务已登记，按下列编号顺序逐项开发、验证并交付。每项完成实现及相应验证后，再开始下一项。

### 子任务清单（共 8 项）

**第一批（按 1 至 4 的顺序开发）**

1. **修复 Antigravity 1.5.22 执行者隔离与工具门禁（k-75ecab922fdb）**（验证：`independent`，涉及沙箱隔离与受保护路径）
   - 行为变化：受限 AGY 执行者（无 `external`）新增屏蔽用户全局 `~/.agents/skills`（AGY 1.5.16 新增发现路径）；`broker` 放行纯界面进度工具 `update_steps`（避免触发权限阻塞误判），并拦截 `run_command` 的 `IsDaemon: true`。
   - 涉及模块：`src/adapters/antigravity/isolation.ts`、`src/adapters/antigravity/broker.ts`、`test/antigravity.test.mjs`。
2. **适配 Antigravity 1.5.22 主会话子 Agent 钩子与插件清单（k-80dd7abad33b）**（验证：`self`）
   - 行为变化：主会话派生的原生子 Agent 触发插件 `SessionStart` / `PreInvocation` 时，依据 AGY 1.5.22 透传的 `rootConversationId !== conversationId` 跳过主会话讨论规范注入；插件模板补齐 `"version"` 字段以通过 `agy plugin validate --strict`（并同步本仓库 `.agents/plugins/knit/plugin.json`）。
   - 涉及模块：`src/adapters/antigravity/host-hook.ts`、`assets/templates/agents/plugins/knit/plugin.json`、`.agents/plugins/knit/plugin.json`、`test/host-hook.test.mjs`、`test/init.test.mjs`。
3. **适配 Pi 1.8.0 执行者环境隔离（k-f29d6d49e548）**（验证：`self`）
   - 行为变化：从执行者隔离环境与 Rex 窗格启动命令中移除 Pi 1.7.0 新增的 `OSC7577_TOKEN`（避免临时 worker 窗格向 Rex 注册会话恢复命令），并清理 Pi 1.7.0 已移除的 `PI_TELEMETRY=0`。
   - 涉及模块：`src/infrastructure/process.ts`、`src/adapters/pi/runtime.ts`、`test/pi-runtime.test.mjs`、`docs/research/REX-PANE.md`。
4. **将 Pi 运行中的 Knit 任务提示改为输入框上方固定展示（k-17b0ec9bcd52）**（验证：`self`）
   - 行为变化：将 Pi 主会话桥接中运行中 Knit 任务的提示从底部 `setStatus` 迁至输入框上方的 `ctx.ui.setWidget("knit", ..., { placement: "aboveEditor" })`，无论在 Rex 还是非 Rex 终端都直接可见，任务结束/取消或会话关闭时清除。
   - 涉及模块：`src/adapters/pi/bridge.ts`、`test/helpers/bridge.mjs`、`test/bridge.test.mjs`、`test/bridge-run.test.mjs`、`docs/design/DESIGN.md`。

**第二批（按文件冲突与能力依赖排序）**

5. **修复 Antigravity 1.5.20+ 后台续聊失败回退（k-23c9de01f307）**（验证：`independent`，依赖 `k-75ecab922fdb`）
   - 行为变化：后台 `stream-json` 恢复原生对话收到 AGY 1.5.20+ 的 `num_turns: 0` 错误回执（如 `conversation "<id>" not found`）时，不再将报错中的 `conversation_id` 视为已确认打开会话，而是返回 `startupFailure: true`，使 `run-execute` 按设计自动回退为完整交接新会话。
   - 涉及模块：`src/adapters/antigravity/execution.ts`、`test/antigravity.test.mjs`、`test/helpers/fake-agy.mjs`。
6. **Pi 主会话接入 pi.appendUsage() 汇总执行者用量（k-92969a32ec66）**（验证：`independent`，依赖 `k-f29d6d49e548`、`k-17b0ec9bcd52`）
   - 行为变化：执行批次结束并唤醒 Pi 主会话时，通过 `pi.appendUsage()` 汇总 Pi 和 Antigravity 两种执行者本次新增的用量。Pi 保留 token 和实际费用，Antigravity 保留 token、费用字段填 `0`。续聊、取消和通知恢复按运行去重，旧版 Pi 沿用已有通知流程。
   - 涉及模块：`src/adapters/pi/bridge.ts`、`src/application/`、`src/cli/run.ts`、相关单测及 `docs/design/DESIGN.md`。

**第三批（收尾与实机复验，各自单独授权）**

7. **全局重装 Knit 并同步本仓库宿主插件（k-322c497ff191）**（验证：`self`，依赖 `k-75ecab922fdb`、`k-80dd7abad33b`、`k-f29d6d49e548`、`k-17b0ec9bcd52`、`k-23c9de01f307`、`k-92969a32ec66`；**执行前须单独取得用户授权**）
   - 行为变化：在 Rex 终端与普通终端各跑一次全量 `npm test` 及 `npm run pack:check`，经用户授权后执行 `npm run pack:install` 更新全局安装包，并在主检出核对宿主插件副本。
8. **Pi 1.8.0 与 Antigravity 1.5.22 真实模型复验（k-e1930aa96532）**（验证：`self`，依赖 `k-322c497ff191`；**执行前须单独取得用户授权**）
   - 行为变化：在临时项目用真实 Pi 1.8.0 和 AGY 1.5.22 与真实模型验收关键路径（隔离、续聊回退、`update_steps`、子 Agent 钩子、Pi 输入框上方状态 `setWidget`、`appendUsage`），并将观察结果、实验范围与待验证项记入 `docs/VALIDATION.md` 与 `docs/AGENT-INTEGRATION.md`。

第 8 项实测发现宿主预置的 `PI_TELEMETRY` 会传入后台执行者。用户已确认，交付第 8 项后实施「Pi 后台执行者继承宿主的 PI_TELEMETRY」（k-0be4c27f5682），并验证后台 RPC 与 Rex 窗格两条启动路径。

用户已确认按本地子进程的修复验证结果收尾。修复后的全局重装与真实模型复验留待后续。Pi 取消后清除提示、Antigravity 数据库内容损坏或客户端拒识时的回退，也留待后续实测。

### 范围外

- 暂不升级 `package.json` 中的 `@earendil-works/pi-schema`（当前 `1.5.0` 运行兼容，无实际收益）。
- 暂不新增 Windows `powershell` 内置工具映射（当前以 macOS 为开发环境）。
- 暂不屏蔽 `~/.gemini/config/sidecars/`（官方文档标明仅 Antigravity App 启用，CLI 未加载）。

## 完成条件

- 清单中的全部子任务已完成、通过各自验证并交付合并进 `main`（或经用户明确决策取消/延后）。
- 本主任务的「结果」记录各子任务的提交号与验收摘要。

## 待澄清

无。

## 相关资料

- `docs/AGENT-INTEGRATION.md` — 核对 Pi 与 Antigravity 主会话和执行者接入协议与验收要求。
- `docs/VALIDATION.md` — 核对现有 Pi 1.6.0 与 Antigravity 1.5.13 验证基线。
- `src/adapters/antigravity/` — 核对 AGY 隔离（`isolation.ts`）、工具门禁（`broker.ts`）、执行续聊（`execution.ts`）与主会话钩子（`host-hook.ts`）。
- `src/adapters/pi/` 与 `src/infrastructure/process.ts` — 核对 Pi 桥接（`bridge.ts`）、运行参数（`runtime.ts`）与主会话环境隔离（`MAIN_SESSION_KEYS`）。
- `assets/templates/agents/plugins/knit/plugin.json` — 核对 AGY 项目插件模板。

## 结果

八个计划子任务均按顺序交付。真实模型复验发现的 Pi 环境变量继承问题也已修复并交付。主会话核对了九份交付归档及对应的 `main` 提交。

| 已合入 `main` 的子任务 | 任务提交 | 验收摘要 |
| --- | --- | --- |
| 1. 修复 Antigravity 1.5.22 执行者隔离与工具门禁（k-75ecab922fdb） | `e498e85` | 5 个场景通过独立审查。macOS 沙箱专项 82 项通过，全量 709 项通过、10 项跳过。 |
| 2. 适配 Antigravity 1.5.22 主会话子 Agent 钩子与插件清单（k-80dd7abad33b） | `802ed74` | 宿主钩子与初始化测试 47 项通过，插件清单通过 `agy plugin validate --strict`，全量 705 项通过、10 项跳过。 |
| 3. 适配 Pi 1.8.0 执行者环境隔离（k-f29d6d49e548） | `1e13273` | 定向测试 66 项通过。Rex 首轮全量记录 2 项失败，窗格关闭断言预期包含“窗格关掉了”，实际值为 `null`。Rex 复跑和独立伪终端各 704 项通过、10 项跳过，首轮失败原因未确定。 |
| 4. 将 Pi 运行中的 Knit 任务提示改为输入框上方固定展示（k-17b0ec9bcd52） | `193b586` | 桥接定向测试 41 项通过、3 项跳过，全量 703 项通过、10 项跳过。并发、恢复和清理均由自动化覆盖，实际终端外观留待实机复验。 |
| 5. 修复 Antigravity 1.5.20+ 后台续聊失败回退（k-23c9de01f307） | `0abd501` | 5 个场景独立审查通过。原对话启动失败只回退一次，执行已开始时保留错误。定向 114 项通过，全量 713 项通过、10 项跳过、0 项失败。审查者另跑调度测试 28 项通过，子沙箱专项依据实现阶段原始输出核验。 |
| 6. Pi 主会话接入 pi.appendUsage() 汇总执行者用量（k-92969a32ec66） | `edde044` | 5 个场景独立审查通过。主会话全量 726 项，716 通过、10 跳过、0 失败。Pi 1.8.0 原生会话管理器验证同一混合批次处理两次仍只有两条用量记录。审查者独立定向 72 通过、3 跳过，嵌套沙箱受限项核对了主会话原始输出。合并后两份原有本地等待提示改动均已恢复并逐文件核对。 |
| 7. 全局重装 Knit 并同步本仓库宿主插件（k-322c497ff191） | `69f2754` | 从干净提交 `edde044` 重装到 mise Node 26.3.0。macOS Terminal 与 Rex 各运行 726 项，均为 716 通过、10 跳过、0 失败。安装的 Pi 桥接与 Antigravity 命令跟踪器均与构建产物逐字节一致。主检出宿主模板一致，Antigravity 1.5.22 插件严格校验通过、零警告。 |
| 8. Pi 1.8.0 与 Antigravity 1.5.22 真实模型复验（k-e1930aa96532） | `44404ab` | Antigravity 的工具门禁、续聊及副本缺失回退、主子会话钩子均有实测记录。Pi 两端正常结算、清除运行提示、唤醒与用量入账通过。后台 RPC 继承宿主预置的 `PI_TELEMETRY`，已由下列后续任务修复。取消后的提示清除、数据库内容损坏与客户端拒识未单独实测。[脱敏实测证据](../12-03-live-validation-pi-1-8-agy-1-5-22/evidence.md) |
| 后续修复 · Pi 后台执行者继承宿主的 PI_TELEMETRY（k-0be4c27f5682） | `6aed46b` | 后台 RPC 和 Rex 窗格共用的环境清理清单加入 `PI_TELEMETRY`。修复前后台子进程复现 `[false,true]`。修复后父环境预置或缺少两个样本键时，两条启动路径的本地子进程均返回 `[false,false]`。类型检查、构建和定向 30 项测试通过。普通终端（GNU Screen）与 Rex 各运行 728 项，均为 718 通过、10 跳过、0 失败。 |

前四项合入后，主检出为 `8daf3e4`。保留主检出原有的两份 Pi 等待提示改动后，`npm run typecheck` 通过，`npm test` 完成构建并运行 719 项测试，709 项通过、10 项跳过、0 项失败。

本机全局 Knit 已从 `edde044` 安装。按用户确认，`6aed46b` 的全局重装与真实模型复验留待后续。Pi 取消任务后的提示清除、Antigravity 数据库内容损坏或客户端拒识时的回退仍待实测。
