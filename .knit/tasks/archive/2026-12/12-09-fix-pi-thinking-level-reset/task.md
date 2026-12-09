---
id: k-37e70e36522d
title: 修复 PiAgentRuntime 在 set_model 后重置 thinkingLevel 的缺陷
status: delivered
stage: null
workflow: feature
verification: self
parent: null
dependsOn: []
priority: P2
createdAt: 2026-12-09T03:47:07.316Z
---

## 目标与范围

修复 `PiAgentRuntime.start()` 启动 Pi 执行者时，调用 `set_model` RPC 会将 Pi 的 `thinkingLevel` 重置回模型/本机默认值（例如 `max`），导致传入的 `--thinking`（如 `high`、`medium`、`low`）实际失效的问题。

问题根因（来自 2026-12-09 实测 `k-7899c2df122a`）：
- `src/adapters/pi/runtime.ts` 在启动 Pi 进程时通过 CLI 参数传了 `--thinking <level>`，随后在 `PiAgentRuntime.start()` 中调用了 `connection.call("set_model", { provider, modelId }, checkTimeoutMs)`。
- 本机 Pi 1.8.0 实测确认：`set_model` 后 `get_state` 返回的 `thinkingLevel` 被重置为本机默认 `max`（导致单轮耗时放大约 3 倍、token 暴涨）；在 `set_model` 之后再调用 `connection.call("set_thinking_level", { level: this.options.thinkingLevel }, checkTimeoutMs)`，`get_state` 确认生效。

### 明确做法与防漂移边界

1. **`src/adapters/pi/runtime.ts` 启动流程修正**：
   - 在 `RuntimeStartCheck["failure"]` 联合类型中补充 `"set_thinking_level_rejected"` 和 `"thinking_level_mismatch"`。
   - 在 `PiAgentRuntime.start()` 中，紧接 `set_model` 成功之后、最终 `get_state` 核对之前：
     - **仅当 `this.options.thinkingLevel !== undefined`** 时，调用 `connection.call("set_thinking_level", { level: this.options.thinkingLevel }, checkTimeoutMs)`；
     - 若返回 `!setThinking.success`，返回 `this.failStart("set_thinking_level_rejected", \`set_thinking_level 被拒绝: ${stringify(setThinking.error)}\`)`；
     - 当 `this.options.thinkingLevel === undefined` 时，**不得**调用 `set_thinking_level`，保持沿用 Pi 客户端缺省等级的既有行为。
   - 在最终 `get_state` 核对中：
     - 若 `this.options.thinkingLevel !== undefined`，读取 `effective.data?.thinkingLevel`；
     - **防误伤兼容规则**：仅当返回的 `thinkingLevel` 为字符串且 `!== this.options.thinkingLevel` 时，返回 `this.failStart("thinking_level_mismatch", \`get_state 思考等级 ${actualThinking} 与请求 ${this.options.thinkingLevel} 不一致\`)`；若 `get_state` 响应中未包含 `thinkingLevel` 字段（如旧版 Pi 或 `test/helpers/fake-pi.mjs` 等轻量模拟夹具），**不得报错**，避免误伤无关夹具与集成测试。
2. **续聊回退边界核对（`src/adapters/pi/execution.ts`）**：
   - 核对 `PiExecutionSession.start()` 中的 `recoverable` 判断：`"set_thinking_level_rejected"` 与 `"thinking_level_mismatch"` 与 `"set_model_rejected"` / `"model_mismatch"` 一样属于配置/客户端不兼容错误，**不应**当作可恢复的会话文件故障回退新会话（保持 `recoverable` 仅限 `connection_closed`、`session_identity_mismatch`、`no_session_state`）。
3. **测试补充（追加到既有 `test/pi-runtime.test.mjs`）**：
   - 使用本地独立模拟 Pi RPC 脚本（沿用 `test/pi-runtime.test.mjs` 既有假 pi 写法，不调用真实模型），覆盖以下全部场景：
     1. 传入 `thinkingLevel: "high"` 时，`start()` 严格按 `get_state` → `set_model` → `set_thinking_level({ level: "high" })` → `get_state` 顺序调用，且启动成功；
     2. 模拟 `set_model` 将内部 `thinkingLevel` 重置为 `"max"`，验证 `set_thinking_level` 将其恢复为 `"high"` 后通过最终 `get_state` 核对；
     3. `set_thinking_level` 返回 `{ success: false, error: ... }` 时，`start()` 返回 `ok: false, failure: "set_thinking_level_rejected"` 且 `detail` 包含错误信息；
     4. `set_thinking_level` 返回成功但最终 `get_state` 返回不一致的 `thinkingLevel` 时，`start()` 返回 `ok: false, failure: "thinking_level_mismatch"`；
     5. 未传入 `thinkingLevel` 时，不发送 `set_thinking_level` 请求且正常启动成功。
   - 若本机存在真实 `pi` CLI，可补一个不消耗模型的离线启动/状态检查验证，但不得发起真实模型 `prompt` 调用。

### 范围外（禁止漂移触碰）
- 不修改 `interactivePiCommand` 交互式窗格路径（交互窗格不走 RPC `set_model`）；
- 不修改 `test/helpers/fake-pi.mjs` 的既有默认行为（除非确有冲突，正常情况下其 `else` 分支已返回 `success: true` 且不返回 `thinkingLevel` 字段）；
- 不发起任何真实模型对话调用。

## 完成条件

### Requirement: 显式指定 thinkingLevel 时在 set_model 后重新生效
`PiAgentRuntime.start()` 在 `set_model` 之后确保请求的 `thinkingLevel` 真正生效，并在拒绝或不一致时显式失败。

#### Scenario: 传入 thinkingLevel 时按序下发并核对
- GIVEN 配置了 `thinkingLevel: "high"`，且 Pi 进程在 `set_model` 后将内部思考等级重置为 `"max"`
- WHEN 调用 `PiAgentRuntime.start()`
- THEN `start()` 在 `set_model` 之后发送 `set_thinking_level`（`{ level: "high" }`）
- AND 最终 `get_state` 核对通过并返回 `ok: true`

#### Scenario: set_thinking_level 被拒绝或最终状态不一致时启动失败
- GIVEN 传入 `thinkingLevel: "low"`
- WHEN Pi 拒绝 `set_thinking_level` 或最终 `get_state` 返回的 `thinkingLevel` 为 `"max"`
- THEN `start()` 分别返回 `failure: "set_thinking_level_rejected"` 或 `"thinking_level_mismatch"` 及清晰诊断信息

#### Scenario: 未传 thinkingLevel 或 get_state 省略 thinkingLevel 字段时保持兼容
- WHEN 未传入 `thinkingLevel`
- THEN `start()` 不发送 `set_thinking_level` RPC 并正常启动
- AND 当传入 `thinkingLevel` 且 `set_thinking_level` 成功、但 `get_state` 未返回 `thinkingLevel` 字段时，不误报 `thinking_level_mismatch`

### 验证命令
- `npm run typecheck` 通过
- `npm run build` 通过
- `node --test test/pi-runtime.test.mjs` 全部通过
- 抽跑使用 `fake-pi.mjs` 的代表性测试（如 `node --test test/run-execute.test.mjs`）确认无回归

交付形式：
- 改动经验证后，经用户确认授权通过 `knit deliver` 提交归档。

## 待澄清

无。

## 相关资料

- `src/adapters/pi/runtime.ts` — 查看 `PiAgentRuntime.start()` 的 `set_model`、`get_state` 与 `RuntimeStartCheck` 失败分类定义
- `src/adapters/pi/execution.ts` — 核对 `PiExecutionSession.start()` 中 `recoverable` 续聊回退边界
- `test/pi-runtime.test.mjs` — 查看现有独立假 pi RPC 夹具与启动检查测试组织方式
- `test/helpers/fake-pi.mjs` — 核对共享假 pi 对未显式分支 RPC 的默认响应及 `get_state` 返回字段
- `docs/VALIDATION.md#2026-12-09 面向智能体规范文本的多模型对抗盲法消融` — 核对实测中观察到的 `thinkingLevel` 重置现象记录

## 结果

已在 PiAgentRuntime.start() 的 set_model 之后显式补发 set_thinking_level RPC（仅当传入 thinkingLevel 时），并新增 set_thinking_level_rejected 与 thinking_level_mismatch 失败诊断（兼容 get_state 省略 thinkingLevel 的旧版与模拟夹具）。在 test/pi-runtime.test.mjs 补齐 5 组本地模拟 RPC 场景测试；npm run typecheck、npm run build 及 node --test test/pi-runtime.test.mjs test/run-execute.test.mjs 共 49 项测试全部通过（0 失败）。
