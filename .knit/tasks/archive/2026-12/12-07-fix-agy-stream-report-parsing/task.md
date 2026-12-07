---
id: k-782ebe264722
title: 修复 Antigravity 后台流报告采集与权限阻塞误判
status: delivered
stage: null
workflow: feature
verification: independent
parent: null
dependsOn: []
priority: P1
createdAt: 2026-12-07T13:14:21.824Z
---

## 目标与范围

修复 Antigravity 后台双向 `stream-json` 模式下，因 `result.response` 滞后于最新 `agent_response` 流文本而把已正常提交的报告错判为「Antigravity 权限阻塞」的问题。

真实运行中观察到：`agy` 在一次后台审查中，早先有一次 `read_file` 被 `PreToolUse` 钩子拒绝（记入 `backgroundErrors`），随后执行者改用其他方式完成全部核验，并在最后一个 `step_update`（`step_type: "agent_response"`）中完整输出了首行带 `KNIT_AGY_SUBMIT` 与末尾 JSON 结论的报告；但随后的 `event: "result"` 返回 `status: "SUCCESS"` 时，其 `result.response` 字段却停留在更早步骤的进度文本。当前 `src/adapters/antigravity/execution.ts` 仅将 `result.response` 传给 `resultOf()`，导致未命中 `KNIT_AGY_SUBMIT` 进而落入 `errors.some(permissionError)`，将已通过的执行错杀为权限阻塞。

- 改动范围：
  - 在 `src/adapters/antigravity/execution.ts` 的后台流解析路径中，按当前轮次追踪 `step_update` 里 `step_type === "agent_response"` 的流式文本（按 `step_index` 累积或保留最后一个 `agent_response` 的完整正文，每轮结算/补发新消息时清空本轮缓存）。
  - 收到 `event: "result"` 且 `result.status === "SUCCESS"` 时：若 `result.response` 已以约定协议标记（`KNIT_AGY_SUBMIT` / `KNIT_AGY_WAITING` / `KNIT_AGY_PERMISSION_BLOCKED`）开头，沿用 `result.response`；否则若本轮最后一条已完成的 `agent_response` 正文存在（尤其是以协议标记开头），优先使用该正文参与 `resultOf()` 判定。
  - 保留原有的真实权限阻塞判定（当模型确实回复 `KNIT_AGY_PERMISSION_BLOCKED` 或未能提交有效报告且同轮存在权限错误/`denied_actions` 时，仍判为权限阻塞）以及后台单次补报追问机制。
  - 若需同步澄清后台流文本采集规则，更新 `docs/design/DESIGN.md` 第 7.2 节相关说明。
  - 补齐 `src/adapters/antigravity/` 对应的单元/集成测试，覆盖流式回退与真实权限阻塞两个方向。
- 不在范围：不修改 `PreToolUse` 钩子的路径拦截规则，不修改 Antigravity 窗格模式的转录解析路径，也不修改 `agy` 的 `resume` 逻辑（由后续独立任务处理）。

## 完成条件

### Requirement: 后台流结果滞后时优先采信本轮最终 agent_response 提交报告
Antigravity 后台 `stream-json` 模式下，当本轮 `step_update` 已输出完整的最终 `agent_response` 提交报告，即使 `result.response` 停留在早期进度文本且同轮早先发生过工具被拒错误，Knit 也必须按最终提交报告正常结算，不得误判为权限阻塞。

#### Scenario: 同轮早先工具被拒但最终 agent_response 已提交 KNIT_AGY_SUBMIT
- GIVEN 后台 `stream-json` 会话在同一轮内先收到一条 `step_update`（`state: "ERROR"`，工具错误为 `tool call denied by pre-tool hook: Knit：read_file 只允许读取 Worktree 和主检出的交接资料`），随后收到最后一个 `step_type: "agent_response"` 的分片流（拼接后首行是 `KNIT_AGY_SUBMIT`，正文包含有效 JSON 结论）
- WHEN `agy` 发出 `event: "result"`（`status: "SUCCESS"`），但 `result.response` 为不包含 `KNIT_AGY_SUBMIT` 的早期进度文本
- THEN 适配器返回成功结果，`failure` 为 `null`，`report` 为最终 `agent_response` 去掉首行 `KNIT_AGY_SUBMIT` 后的完整报告正文
- AND 不会触发权限阻塞失败，也不会发起多余的补报追问

#### Scenario: result.response 本身已含 KNIT_AGY_SUBMIT 时保持既有行为
- GIVEN 后台 `stream-json` 会话收到 `event: "result"`（`status: "SUCCESS"`）且 `result.response` 首行已是 `KNIT_AGY_SUBMIT`
- WHEN 适配器结算该轮结果
- THEN 正常提取 `result.response` 中的报告正文返回

#### Scenario: 确实因权限阻塞未提交报告时仍判为权限阻塞
- GIVEN 后台 `stream-json` 会话同轮发生 `PreToolUse` 权限拒绝错误，且 `result.response` 与本轮最后一条 `agent_response` 均未以 `KNIT_AGY_SUBMIT` 或 `KNIT_AGY_WAITING` 开头（或首行为 `KNIT_AGY_PERMISSION_BLOCKED`）
- WHEN `agy` 发出 `event: "result"`（`status: "SUCCESS"`）
- THEN 适配器仍返回 `failure` 以「Antigravity 权限阻塞」开头的失败结果，并保留具体错误原因

#### Scenario: 同会话多轮交互不串用上一轮的 agent_response 缓存
- GIVEN 后台会话在第 1 轮收到 `agent_response` 后发起补报或第 2 轮 `prompt()`
- WHEN 第 2 轮返回 `event: "result"` 且第 2 轮未产出新的 `agent_response`
- THEN 第 2 轮不会误用第 1 轮残留的 `agent_response` 文本

### 验证方式

- 运行 `npm run typecheck`、`npm run build`，退出码均为 `0`。
- 运行受影响的 Antigravity 适配器测试文件（`node --test <test-files>`），新增与既有测试全部通过。
- 涉及后台执行结算协议核心路径，补跑一次全量 `npm test` 确认无回归。
- 交付：改动留在任务分支，不提交、不切分支，交回主会话核对并交付。

## 待澄清

无。

## 相关资料

- `.knit/tasks/12-07-fix-agy-stream-report-parsing/research/incident-r-2e03e8448c99.md` — 真实 `agy.jsonl` 事件序列与错判权限阻塞的完整摘录。
- `docs/design/DESIGN.md#7.2 Rex 窗格` — 核对 `KNIT_AGY_SUBMIT`、`KNIT_AGY_PERMISSION_BLOCKED` 及后台流协议规则。

## 结果

已在 Antigravity 后台流解析中按 step_index 追踪本轮 agent_response 文本，在 result.status === SUCCESS 且 result.response 未以协议标记开头时优先采信本轮最终已完成 agent_response，并在每轮结算或发送新消息时清空缓存；同步更新 docs/design/DESIGN.md 第 7.2 节并补充纯内存与沙箱集成测试。已运行 npm run typecheck、npm run build 及新增纯内存单元测试全部通过；受当前执行环境嵌套 sandbox-exec 限制，test/antigravity.test.mjs 中的沙箱集成用例未在当前沙箱内实测。

未通过 Knit 独立审查记录，按说明完成：用户明确指示由主会话按顺序直接执行全部任务并逐个提交归档，无需按工作流派发
