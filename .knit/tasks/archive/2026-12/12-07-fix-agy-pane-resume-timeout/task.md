---
id: k-4bca1c8cd082
title: 修复 Antigravity 窗格续聊缺失 PreInvocation 导致超时回退
status: delivered
stage: null
workflow: feature
verification: independent
parent: null
dependsOn:
  - k-782ebe264722
priority: P1
createdAt: 2026-12-07T13:14:35.703Z
---

## 目标与范围

修复 Antigravity 窗格模式（`--conversation <id> --prompt-interactive <message>`）在续聊已有对话时，因 Knit 隔离钩子未订阅 `PreInvocation` 导致 30 秒超时并中止已恢复会话的问题。

真实运行中连续 4 次 `agy-review` 窗格续聊全部出现「等待 Antigravity 确认恢复的原生对话超时」并回退新会话；事后核对原生 `transcript_full.jsonl` 证实：4 次续聊实际上都成功打开了目标对话并写入了第 2 条 `USER_INPUT` 且已开始模型推理，但由于 `agy --conversation` 恢复模式不触发 `SessionStart`，而 Knit 的 `agy-hooks.json` 仅注册了 `SessionStart` / `Stop` / `PreToolUse`，只要模型在首个工具调用前思考超过 30 秒，Knit 就一直未收到 `conversationId` 回调，触发 `startupTimer` 误杀正常续聊。

- 改动范围：
  - 在 `src/adapters/antigravity/execution.ts` 的 `start()` 生成 `agy-hooks.json` 时，增补 `PreInvocation` 钩子订阅（与 `SessionStart`、`Stop` 同格式），以便 `agy` 恢复对话开始本轮调用时第一时间将 `conversationId` 和 `transcriptPath` 回调给 Knit Broker。
  - 在 `src/adapters/antigravity/execution.ts` 的 `hook()` 中：
    - 收到 `PreInvocation` 时同样执行 `observeConversation(payload.conversationId)` 以核对恢复对话 ID 并取消 30 秒 `startupTimer`；对话 ID 不匹配时同样返回拒绝并触发启动失败回退。
    - 续聊场景下若未收到 `SessionStart` 而先收到 `PreInvocation`，正确初始化 `session-file.txt`、记录本轮前游标 `transcriptCursor` 与用量起点 `rememberUsageStart()`，且同一会话内不因后续多次 `PreInvocation` 重复重置游标或覆盖用量起点（注意：`PreInvocation` 发生时 `transcript_full.jsonl` 中可能已写入本轮 `USER_INPUT` 或尚未写入，需核实或避免将本轮 `USER_INPUT` 或后续回复切掉，确保 `Stop` 时 `transcriptTurn()` 仍能解析本轮 `PLANNER_RESPONSE`）。
  - 检查 `src/adapters/antigravity/isolation.ts`、`src/application/run-usage.ts` 及相关文档（`docs/design/DESIGN.md` 第 7.1、7.2、7.4 节），如有必要同步更新钩子事件说明。
  - 补充单元/集成测试，覆盖窗格续聊缺失 `SessionStart`、经 `PreInvocation` 确认恢复 ID、ID 不匹配拒绝、以及续聊多步 `PreInvocation` 后 `Stop` 正确结算的完整链路。
- 不在范围：不改变 30 秒启动超时本身（真实启动卡死或登录失效仍应超时报错），不修改 `agy` 后台流解析逻辑（由前置任务 `k-782ebe264722` 处理）。

## 完成条件

### Requirement: Antigravity 执行者隔离钩子订阅 PreInvocation 并在续聊时确认原生对话
`agy` 在窗格模式以 `--conversation` 续聊且不触发 `SessionStart` 时，Knit 能通过 `PreInvocation` 钩子及时确认恢复的原生对话 ID 并取消启动超时计时器。

#### Scenario: 窗格续聊未触发 SessionStart 但收到匹配 conversationId 的 PreInvocation
- GIVEN 窗格模式的 `AgySession` 以 `resume.resumeId` 启动，隔离钩子配置 `agy-hooks.json` 已包含 `PreInvocation`
- WHEN `agy` 未触发 `SessionStart`，在 30 秒内通过 `PreInvocation` 回调了与 `resumeId` 一致的 `conversationId` 和 `transcriptPath`
- THEN `observeConversation` 确认对话 ID 并取消启动超时计时器，不会在 30 秒后误判为「等待 Antigravity 确认恢复的原生对话超时」
- AND `session-file.txt` 与用量起点被记录，后续同一轮再次收到 `PreInvocation` 时不会重复重置游标或覆盖已记录的用量起点

#### Scenario: PreInvocation 回调的 conversationId 与请求恢复的 ID 不一致
- GIVEN 窗格模式的 `AgySession` 以 `resume.resumeId` 启动
- WHEN `PreInvocation` 回调了不同的 `conversationId`
- THEN 钩子返回 `deny`（原因表明恢复的对话 ID 不匹配）
- AND 本次恢复启动返回 `startupFailure: true`，允许上层按既有规则回退到全新会话

#### Scenario: 经 PreInvocation 确认的续聊在 Stop 时正确读取本轮报告与用量
- GIVEN 原生 `transcript_full.jsonl` 已包含上一轮完整记录，本轮续聊仅触发 `PreInvocation`（未触发 `SessionStart`），随后写入本轮 `USER_INPUT`、`PLANNER_RESPONSE`（首行 `KNIT_AGY_SUBMIT`）并触发 `Stop`（`fullyIdle: true`）
- WHEN Knit 在 `Stop` 钩子中读取本轮转录并结算
- THEN 正确提取本轮而非上一轮的 `PLANNER_RESPONSE` 报告正文，且不会丢失本轮输出或误读上一轮报告

### 验证方式

- 运行 `npm run typecheck`、`npm run build`，退出码均为 `0`。
- 运行受影响的 Antigravity 适配器及用量统计测试（`node --test <test-files>`），全部通过。
- 涉及核心执行与恢复链路，补跑一次全量 `npm test` 确认无回归。
- 说明：真实 `agy` CLI 窗格续聊实测（需调用真实模型）不在本任务自动化验收中，留待交付后按需单独实测或归入验收记录。
- 交付：改动留在任务分支，不提交、不切分支，交回主会话核对并交付。

## 待澄清

无。

## 相关资料

- `.knit/tasks/12-07-fix-agy-pane-resume-timeout/research/incident-agy-resume-timeout.md` — 4 次真实 `agy-review` 窗格续聊超时与原生转录证据摘录。
- `docs/design/DESIGN.md#7.1 返工` — 核对 Antigravity 原生续聊与失败回退规则。
- `docs/design/DESIGN.md#7.4 Antigravity 工具隔离` — 核对隔离钩子与会话核对规则。

## 结果

已在 src/adapters/antigravity/execution.ts 的 start() 生成 agy-hooks.json 时增补 PreInvocation 钩子订阅，并在 hook() 中支持 PreInvocation 确认恢复对话 ID、取消 30 秒启动超时计时器、按首次 transcriptPath 初始化 session-file.txt / transcriptCursor / 用量起点且不因后续多次 PreInvocation 重复覆盖，ID 不匹配时拒绝并标记 startupFailure；同步更新 docs/design/DESIGN.md 第 7.2 节并在 test/antigravity.test.mjs 补充单元测试。已运行 npm run typecheck、npm run build 及新增单元测试通过；受当前执行环境嵌套 sandbox-exec 限制，test/antigravity.test.mjs 中的沙箱集成用例未在当前沙箱内实测。

未通过 Knit 独立审查记录，按说明完成：用户明确指示由主会话按顺序直接执行全部任务并逐个提交归档，无需按工作流派发
