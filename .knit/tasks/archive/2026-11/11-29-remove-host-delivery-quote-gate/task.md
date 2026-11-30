---
id: k-2426f4e637f5
title: 移除宿主桥接的交付原话硬拦截并保留授权记录留痕
status: delivered
stage: null
verification: independent
parent: null
dependsOn: []
priority: P1
createdAt: 2026-11-29T14:46:09.098Z
---

## 目标与范围

移除全部四个宿主桥接（Pi、Antigravity、WorkBuddy、Qoder）中对 `knit deliver` 的“会话聊天原话逐字核对”硬拦截，同时保留 `knit deliver --authorization <说明>` 的非空记录留痕与内置交付规范的授权约束。

背景与原因：当用户通过宿主交互式选项卡片（如 Pi 的 `question`、Antigravity 的 `ask_question` 等）明确点击同意交付时，确认结果以 `toolResult` 而非 `role: "user"` 聊天文本写入会话记录。现行逐字比对机制只认纯文本用户聊天消息，导致用户明明已授权仍被桥接卡死、被迫再手动复制粘贴“原话”。而 `knit deliver` 仅执行可逆的本地归档与本地提交（不推送、不发布），脆弱的程序级原文比对弊大于利。

改动范围与思路：

- **Pi 桥接实现（`src/adapters/pi/bridge.ts`）**：
  - `knit_deliver` 不再调用 `userMessageSaying` 扫描会话历史比对 `role === "user"` 原文；非预览交付仅检查 `authorization` 非空并原样传给 `knit deliver --authorization=...`（不再拼 `user:<id>`）。
  - `tool_call` 钩子不再因 `quotes` 不匹配聊天原文而阻止 `bash` 中运行 `knit deliver`，同时完整保留 `bash` 命令里的 `knit run start` / `cancel` 等待跟踪与命令改写。
  - 更新 `knit_deliver` 工具描述，说明 `authorization` 记录用户同意交付的依据或原话（包含选项确认等），不再要求“当前会话纯文本聊天消息的整条或完整一行”。
  - 薄转发壳模板 `assets/templates/pi/extensions/knit.ts` 不含授权逻辑，无需改动。
- **Antigravity / WorkBuddy / Qoder 钩子与共享命令检查**：
  - 在 `src/application/host-command.ts` 与 `src/cli/knit.ts`（`hook pi tool-call`）中移除 `deliver` 授权原话抽取与逐字匹配拒绝逻辑，并精简已不再需要的转录解析辅助函数（`src/adapters/antigravity/host-hook.ts`、`src/adapters/desktop-host-hook.ts`、`src/adapters/workbuddy/host-hook.ts`、`src/adapters/qoder/host-hook.ts` 中的 `userMessages` / `userText` 等仅服务于交付原文比对的代码）。
  - **严格保留所有非授权核对的钩子能力**：
    - `knit context --use/--unuse` 和 `knit task new` 的会话环境变量注入（`KNIT_HOST`、`KNIT_HOST_SESSION`）；
    - Antigravity 对 `knit run start` 和 `knit workflow validate --env` 补齐 `KNIT_SESSION_AGENT`；
    - WorkBuddy 与 Qoder 对 `knit run start` 的拒绝拦截（`rejectStartReason`）；
    - Pi `bash` 派发与取消的 `runActions` 识别与自动等待跟踪；
    - `canSkipHostCommand` 普通命令快路径不加载 `sh-syntax`。
- **CLI 文案与 `record.json` 审计留痕**：
  - `src/cli/deliver.ts` 与 `src/application/delivery.ts` 保持非预览交付必须提供非空 `--authorization` 并写入 `record.json`，更新帮助文案与错误提示（去掉“逐字原话整条或完整一行”的过时表述，改为记录用户同意交付的说明/原话）。
- **文档、规则模板与测试**：
  - 同步更新 `assets/templates/agents/plugins/knit/rules/AGENTS.md`、`docs/design/DESIGN.md`（§8、§9）与 `docs/AGENT-INTEGRATION.md`。
  - 更新 `test/host-hook.test.mjs`、`test/bridge.test.mjs` 与相关交付测试，确保移除原话硬拦截的同时所有其余钩子与交付护栏继续受测保护。

范围外：不取消 CLI 层 `--authorization` 非空留痕（仅移除宿主桥接的转录原文核对拦截）；不执行全局 `npm run pack:install` 或刷新本仓库 `.agents/plugins/knit/` 副本。

## 完成条件

### Requirement: 各宿主桥接不再因转录原话比对拦截交付

#### Scenario: Pi 与命令型宿主对非空授权说明直接放行并写入记录

- GIVEN 用户在当前会话中未以纯文本聊天消息发送授权原话（例如仅通过选项卡片点击确认）
- WHEN 通过 Pi 的 `knit_deliver` 工具、Pi 的 `bash` 工具，或 Antigravity、WorkBuddy、Qoder 的 `PreToolUse` 钩子运行带非空 `--authorization` 的 `knit deliver`
- THEN 各宿主桥接均放行该交付调用，不再以“找不到用户说过这句话”或“无法核对交付授权”拒绝；真实交付将授权说明写入 `record.json`，预览 `--preview` 仍免授权且不做修改；非预览缺少非空 `--authorization` 时 CLI 仍明确拒绝。

#### Scenario: 保留所有非交付授权的宿主钩子与安全护栏

- GIVEN 普通命令以及 `knit context --use/--unuse`、`knit task new`、`knit run start`、`knit run cancel`、`knit workflow validate --env` 命令
- WHEN 经由各宿主 `PreToolUse` / `tool_call` 钩子处理
- THEN 普通命令仍走 `canSkipHostCommand` 快路径且不加载 `sh-syntax`；会话环境变量注入、Antigravity 的 `KNIT_SESSION_AGENT` 注入、WorkBuddy 与 Qoder 对 `knit run start` 的拦截，以及 Pi 对 `bash` 派发和取消的等待跟踪全部保持原有行为。

#### Scenario: 独立审查、全量回归测试与文档同步通过

- WHEN 运行 `npm run typecheck`、`npm run build`、`npm run pack:check` 及全量 `npm test`（涉及授权核对、跨层契约与公共模板）并完成独立审查
- THEN 全部检查与测试通过，且 `docs/design/DESIGN.md`、`docs/AGENT-INTEGRATION.md` 与规则模板文档已同步更新。

## 待澄清

## 相关资料

- `src/adapters/pi/bridge.ts`、`assets/templates/agents/plugins/knit/rules/AGENTS.md`、`assets/standards/delivery.md`
- `src/application/host-command.ts`、`src/cli/knit.ts`、`src/cli/deliver.ts`、`src/application/delivery.ts`
- `src/adapters/antigravity/host-hook.ts`、`src/adapters/desktop-host-hook.ts`、`src/adapters/workbuddy/host-hook.ts`、`src/adapters/qoder/host-hook.ts`
- `test/host-hook.test.mjs`、`test/bridge.test.mjs`、`test/deliver.test.mjs`
- `docs/design/DESIGN.md`、`docs/AGENT-INTEGRATION.md`

## 结果

Pi、Antigravity、WorkBuddy、Qoder 已支持从选项确认等途径记录用户同意交付的依据。非预览交付仍要求非空授权并写入 record.json。会话绑定、桌面宿主派发限制、Pi 等待跟踪与快路径均已验收，设计、规则模板及 README 已同步。Antigravity 独立审查通过，定向 108/108，类型检查、构建与打包检查均通过。审查沙箱限制嵌套沙箱和进程检查，主会话在独立检出核对了与最终改动相同的补丁，含跨卷全量 699/699，零失败、零跳过。
