---
id: k-80dd7abad33b
title: 适配 Antigravity 1.5.22 主会话子 Agent 钩子与插件清单
status: delivered
stage: null
verification: self
parent: k-2a89818c91ec
dependsOn: []
priority: P2
createdAt: 2026-12-03T13:02:14.847Z
---

## 目标与范围

适配 Antigravity CLI 1.5.22 主会话插件的两项改进：

1. **子 Agent 跳过主会话讨论规范注入**：AGY 1.5.22 修复了自定义 `hooks.json` 命令钩子在子 Agent 中省略 `rootConversationId` 的问题。当 AGY 主会话派生原生子 Agent（如 `research`、`self` 等）时，子 Agent 的 `conversationId` 与 `rootConversationId` 不同；当前 `agyHostHook` 仅检查 `conversationId`，导致子 Agent 触发 `SessionStart` / `PreInvocation` 时被当作未选中任务的新主会话注入整套 Knit `discuss` 规范，干扰子 Agent 执行。
   - 改动：`SessionStart` 与 `PreInvocation` 事件中，若输入 payload 同时包含非空字符串 `rootConversationId` 与 `conversationId` 且二者不相等，直接返回 `{}`，不注入主会话上下文，也不为子会话创建 `.knit/.runtime/host-sessions/` 状态文件。
   - 主会话本身（缺少 `rootConversationId` 或 `rootConversationId === conversationId`）保持原行为不变；`PreToolUse` 保持原命令检查与放行行为不变。
2. **补齐项目插件 `plugin.json` 的 `version` 字段**：AGY 1.5.22 的 `agy plugin validate .agents/plugins/knit --strict` 对缺少 `"version"` 的插件报告 warning。在插件模板 `assets/templates/agents/plugins/knit/plugin.json` 中补齐合法 SemVer `"version"`（例如与包版本一致的 `"0.1.0"`），并同步更新本仓库 `.agents/plugins/knit/plugin.json`。

涉及模块：`src/adapters/antigravity/host-hook.ts`、`assets/templates/agents/plugins/knit/plugin.json`、`.agents/plugins/knit/plugin.json`、`test/host-hook.test.mjs`、`test/init.test.mjs`。

范围外：
- 不添加插件 `logo` 字段（非 warning，仅可选提示）。
- 不修改 Antigravity 执行者的隔离钩子（`execution.ts` / `broker.ts`）。

## 完成条件

- 在 `SessionStart` 与 `PreInvocation` 中，当 payload 携带 `rootConversationId` 且与 `conversationId` 不同时，`agyHostHook` 返回 `{}`，不注入上下文、不写宿主会话状态文件。
- 当 payload 不含 `rootConversationId`，或 `rootConversationId === conversationId` 时，主会话的规范注入、去重与任务切换行为与之前完全一致。
- `assets/templates/agents/plugins/knit/plugin.json` 与 `.agents/plugins/knit/plugin.json` 均包含有效 `"version"` 字段；在具备 `agy` 的环境下运行 `agy plugin validate .agents/plugins/knit --strict` 退出码为 0 且无 warning。
- 补充针对子 Agent 跳过注入及模板 `plugin.json` 的自动化测试。
- `npm run typecheck`、`npm run build`、`npm run pack:check` 及全量 `npm test`（因涉及公共模板）全部通过。

## 待澄清

无。

## 相关资料

- `src/adapters/antigravity/host-hook.ts` — 核对当前 `SessionStart`、`PreInvocation`、`PreToolUse` 处理逻辑。
- `assets/templates/agents/plugins/knit/plugin.json` 与 `.agents/plugins/knit/plugin.json` — 核对插件清单模板及本仓库副本。
- `test/host-hook.test.mjs` 与 `test/init.test.mjs` — 核对 AGY 宿主钩子与模板初始化/升级回归测试。
- `docs/AGENT-INTEGRATION.md` — 核对 Antigravity 主会话钩子协议说明。

## 结果

首次派发的执行者将显示用行号 :1 当作文件路径，未产生改动。主会话在首次派发的工作树内完成实现和自验。SessionStart 和 PreInvocation 遇到标明不同根会话的原生子 Agent 时返回 {}，不创建子会话状态文件；根会话的注入、去重、任务切换及 PreToolUse 命令检查经回归测试通过。插件模板和仓库副本均声明版本 0.1.0，本机 agy 1.5.22 严格校验退出 0，无 warning（仅可选 logo 提示）。npm run typecheck、npm run build、npm run pack:check 和 git diff --check 通过，host-hook 与 init 定向测试 47/47 通过；最后一次全量 npm test 共 715 项，705 通过、10 跳过、0 失败。
