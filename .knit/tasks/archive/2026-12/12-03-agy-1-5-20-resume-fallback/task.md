---
id: k-23c9de01f307
title: 修复 Antigravity 1.5.20+ 后台续聊失败回退
status: delivered
stage: null
verification: independent
parent: k-2a89818c91ec
dependsOn:
  - k-75ecab922fdb
priority: P1
createdAt: 2026-12-03T13:02:26.525Z
---

## 目标与范围

修复 Antigravity CLI 1.5.20+ 行为变更导致的后台原生续聊回退回归：

- **背景与复现事实**：在 AGY 1.5.13 时期，headless `stream-json` 传入无法恢复的 `--conversation <id>` 会静默新建会话（返回不同 ID）或在确认 ID 前异常退出。从 AGY 1.5.20 起（已在 1.5.22 实测确认），当 `--conversation <id>` 对应的对话不存在或无法打开时，`agy` 会立即输出一条 JSONL 事件并以退出码 `1` 退出：
  ```json
  {"event":"result","result":{"conversation_id":"<请求的ID>","status":"ERROR","response":"","error":"conversation \"<请求的ID>\" not found","duration_seconds":0.00007,"num_turns":0,"usage":{...},"finished_reason":"error"}}
  ```
- **现有缺陷**：`src/adapters/antigravity/execution.ts` 的 `background()` 在收到上述 `result` 事件时，先执行 `observeConversation(event.conversation_id ?? object(event.result)?.conversation_id)`，错误地把 `status: "ERROR"` 且尚未执行任何轮次（`num_turns === 0`）的报错回执里的 `conversation_id` 当作已确认恢复的原生对话记入 `this.conversationId`，导致后续 `if (this.input.resume && !this.conversationId)` 失效，未返回 `startupFailure: true`。结果 `run-execute.ts` 将本次恢复判为直接失败，不再自动回退为完整交接的新会话。
- **目标改动**：
  - 在 `stream-json` 后台续聊模式下，当首个到达的 `result` 事件属于恢复启动失败（在尚未通过先前事件或钩子确认恢复成功的前提下，收到 `status !== "SUCCESS"` 且 `num_turns === 0` 或对话未找到/无法恢复类启动错误）时，不得把该错误回执里的 `conversation_id` 视为已成功恢复的会话；应通过 `startupError(...)` 返回 `{ report: null, failure: ..., startupFailure: true }`，交由 `run-execute.ts` 自动回退新会话（同时保持 `run-execute.ts` 对模型不存在/可执行文件错误不回退的现有语义）。
  - 正常恢复后在对话执行中途出错（已确认对话或 `num_turns > 0`）时，保持原有失败结算语义，不得误回退重跑。

涉及模块：`src/adapters/antigravity/execution.ts`、`test/antigravity.test.mjs`、`test/helpers/fake-agy.mjs`。

范围外：
- 不改动 `isolation.ts` 与 `broker.ts`（见前置子任务 `k-75ecab922fdb`）。
- 不改动 `run-execute.ts` 中对模型错误不回退的既定规则。

## 完成条件

### Requirement: 后台续聊仅在原会话未启动时回退完整交接

#### Scenario: 首条回执回显请求的 ID，但原对话不存在

- GIVEN Knit 已选择后台原生续聊，先前的事件和钩子均未确认打开请求的对话
- WHEN AGY 在首条 `result` 的 `result` 对象中返回原请求 `conversation_id`、`status: "ERROR"`、`num_turns: 0` 和 `conversation "…" not found`，随后以退出码 1 结束
- THEN 执行者保留原始失败原因，返回 `report: null` 和 `startupFailure: true`
- AND 完整派发链路仅回退一次，新会话收到完整交接、使用新的会话 ID，并能正常完成

#### Scenario: 回执缺少轮数但明确说明无法恢复原对话

- GIVEN 后台续聊尚未确认打开原对话
- WHEN 首条失败 `result` 回显请求的 ID，未给出 `num_turns`，错误明确说明请求的对话不存在或无法打开
- THEN 执行者将其判为恢复启动失败，交由既有新会话回退处理

#### Scenario: 先前的事件或钩子已确认原对话

- GIVEN 后台续聊已从先前的正常事件或钩子确认打开了请求的对话
- WHEN 随后的 `result` 报错，即使回执给出的 `num_turns` 为 0
- THEN 按已开始的执行结算并保留错误，不标记 `startupFailure: true`，也不启动新会话重跑

#### Scenario: 首条结果表明会话已经执行过轮次

- GIVEN 后台续聊此前尚未收到单独的会话确认
- WHEN 首条失败 `result` 带有请求的 `conversation_id`，且 `num_turns > 0`
- THEN 记录本次执行失败，不标记 `startupFailure: true`，也不启动新会话重跑

#### Scenario: 未知模型或可执行文件错误

- WHEN 后台续聊遇到既有 `run-execute.ts` 规则识别的未知模型错误，或启动可执行文件时报该规则列出的错误
- THEN 记录对应失败原因，不派发备用新会话

`test/antigravity.test.mjs` 和 `test/helpers/fake-agy.mjs` 应覆盖同 ID 的零轮报错回退与已经执行过轮次时不重跑。运行 `npm run typecheck`、`npm run build` 和全量 `npm test`，由未参与实现的执行者独立审查上述场景与实际验证结果。

## 待澄清

无。

## 相关资料

- `src/adapters/antigravity/execution.ts` — 核对 `observeConversation`、`background` 与 `startupError` 的恢复判定时序。
- `src/application/run-execute.ts` — 核对 `executeSession` 根据 `startupFailure` 自动回退新会话的条件及例外正则。
- `test/antigravity.test.mjs` 与 `test/helpers/fake-agy.mjs` — 核对现有 `stream`/`pane`/`missing`/`incompatible`/`wrong-id` 返工续聊回退测试与夹具。
- `docs/design/DESIGN.md` — 核对第 7 节中原生续聊失败回退与“开始执行后不重复执行”的设计约束。

## 结果

Antigravity 1.5.20+ 后台续聊收到回显原会话 ID 的零轮错误回执，或缺少轮数但明确报告对话打不开时，会保留原始错误，并仅回退一次。新会话使用新 ID、收到完整交接并完成任务。先前事件或钩子已确认原会话，或回执表明已执行过轮次时，执行按原错误结算。未知模型和可执行文件错误继续直接失败。主会话核对了 3 个文件的实际差异和原始测试统计。实现阶段类型检查、构建、差异格式均通过，定向测试 114/114，全量 723 项中 713 通过、10 跳过、0 失败。独立审查 r-2e559101aa63 对 5 个验收场景给出 pass，独立复跑执行调度测试 28/28，并对编译后的适配器和调度链路核对了启动次数、会话 ID、交接内容及错误。审查沙箱因 mkdtemp EPERM 无法复跑需要子沙箱的 Antigravity 专项测试，对应结果由实现阶段原始日志核实。在线模型复验留待第 8 项。
