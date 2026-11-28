---
id: k-7a4922a00e1e
title: 修复 Pi 执行完成通知的忙时投递、压缩防丢与 Shell 挂载
status: delivered
stage: null
verification: independent
parent: null
dependsOn:
  - k-72cbe3f04c43
priority: P2
createdAt: 2026-11-28T03:06:13.900Z
---

## 目标与范围

沿用现有的 `knit run wait <taskId>` 与 Pi 桥接通知机制，在不新增持久化消息登记表、后台目录监听或跨宿主新协议的前提下，解决 Pi 主会话中执行完成通知在忙时滞后、撞上在线压缩中止时被静默清空、通过 Pi `bash`（含 `codemode` 内调 `tools.bash`）派发时漏挂等待，以及主会话明知有通知仍反复轮询四个问题。本项与 `修复 Pi 动态上下文注入造成的提示词缓存失效（k-72cbe3f04c43）` 共用 `assets/templates/pi/extensions/knit.ts`，排在其后实施。

明确不做与边界：

- 不新建 `.knit/.runtime/` 下的持久化通知队列、ack 文件或常驻后台扫描进程。
- 不修改 `AgentAdapter` 执行者契约，也不修改 Antigravity、WorkBuddy、Qoder 的现有钩子或 `src/contracts/host.ts` 宿主注册表协议（Antigravity 继续沿用原生后台 `knit run wait`，执行者继续只向 `worker` 回报结果）。
- 独立外部终端或用户手动 `!` 命令触发的 `knit run start` 不自动唤醒 Pi 会话；Pi 会话重载或关闭（`session_shutdown`）后继续沿用现行设计，不再继续等待，下一轮注入和 `status` 可见结果。
- 不改变通用 CLI `knit run start` 的标准输出文案，避免误导 Antigravity 等依赖显式后台 `knit run wait` 的宿主；不修改受保护路径。

### 背景与证据

已核实 2026-11-27 至 28 日的本机 Pi 主会话记录（共 2,867 条条目）中全部 29 次成功派发：

- **15 次审查绕过等待挂载**：4 次直接通过 `bash`、11 次通过 `codemode` 内调 `tools.bash` 运行带环境变量前缀的 `AGY_CLI_DISABLE_AUTO_UPDATE=true KNIT_AGY_BIN=... knit run start`，绕过了只在 `knit_run` 中挂载的 `notifyWhenEnded`。其中审查 `r-b49345e0d36f` 在约 18 分钟内被主会话限时等待 16 次，前 15 次均返回正在运行。
- **14 次 `knit_run` 派发仅记录到 2 条 `knit.run-ended`，其余 12 条精确归因已核实**：
  - 7 次直接调 `knit_run`、7 次经 `codemode` 内调 `tools.knit_run`。仅 `r-0251890696ee` 在主会话空闲时不到 1 秒开启新一轮；`r-d81a10e94f88` 于 UTC 00:08:12 结束，因 `followUp` 排队等到 00:18:26 主会话自然 `stop:stop` 时才处理（滞后 10 分钟）。
  - 另外 12 次均在主会话连续调工具（`isStreaming === true`）期间结束并排入 `agent.followUpQueue`，随后在自然 `stop:stop` 前触发了 `sol-pi` 在线压缩的 `context.abort()`；Pi 1.7.0 TUI 绑定的 `abortHandler` 调用 `restoreQueuedMessagesToEditor` → `session.clearQueue()` → `agent.clearAllQueues()`，而扩展通过 `pi.sendMessage` 排入的 `CustomMessage` 不在用户输入队列中，导致 10 次压缩中止累计将这 12 条排队通知全部静默清空。
- **Pi 1.7.0 运行机制已核实**：
  - `deliverAs: "steer"` 配合 `triggerTurn: true` 会在空闲时开启新一轮，忙时等当前 assistant 消息的全部工具调用产出 `toolResult` 后在 `turn_end` 边界立即消费，不破坏 tool_call / tool_result 配对。
  - Pi 1.7.0 的 `_executeNestedToolCall` 会让 `codemode` 内调用的 `tools.bash` 同样经过扩展的 `tool_call` 和 `tool_result` 钩子。

### 修复方案

1. **改用 `steer` 实现忙时及时投递**：将 Pi 桥接中 `notifyWhenEnded` 的 `pi.sendMessage` 选项由 `{ deliverAs: "followUp", triggerTurn: true }` 改为 `{ deliverAs: "steer", triggerTurn: true }`，确保空闲时自动开启新一轮、忙时在下一个安全工具调用边界收到结果。
2. **纯内存防 `abort` / 压缩清队列兜底**：
   - 发出的每条 `knit.run-ended` 携带唯一通知标识（写入 `details`，例如任务与本次通知 ID），扩展在内存中登记尚未确认落盘的通知。
   - 监听 `message_end`，观察到对应 `knit.run-ended` 真正进入当前会话后从待确认表移除。
   - 监听 `agent_settled`（当 `event.aborted === true`）与 `session_compact`：若内存待确认表中仍有未落盘通知，且当前会话分支尚未出现该通知标识，则自动补发一次；已落盘或已存在于分支中的通知不重复发送。`session_shutdown` 时清空待确认表并停止所有等待进程。
3. **覆盖 Pi `bash`（含 `codemode` 嵌套 `tools.bash`）的派发与整批取消**：
   - 扩展 `src/application/host-command.ts` 与 `knit hook pi tool-call` 的命令识别结果，利用现有 shell AST 解析识别 `bash` 中的 `knit run start <taskId>` 与整批 `knit run cancel <taskId>`（兼容 `KNIT_AGY_BIN=...`、`env` 等前缀，排除带 `--run` 的单成员取消）。
   - 在 Pi 桥接中按 `toolCallId` 关联 `tool_call` 与 `tool_result`：当 `bash` 成功执行 `knit run start <taskId>`（`isError !== true`）时，在当前会话内复用现有 `notifyWhenEnded(pi, waiting, taskId)`；当 `bash` 成功执行整批 `knit run cancel <taskId>` 时，复用现有 `stopWaiting(waiting, taskId)`。
   - 完整保留既有 `knit run wait` 对并行审查汇合、部分失败、单成员取消继续等待、快速完成和 worker 意外退出的处理，且天然隔离同一项目的多个 Pi 会话。
4. **Pi 专属防轮询回执提示**：在 Pi 桥接的 `knit_run` 工具说明与 `start` 成功回执（及 `bash` 挂载等待的必要提示，仅限 Pi 桥接层）中写明执行者在后台运行，无其他工作时直接结束当前轮等待自动通知，无需反复调用限时 `wait` 或 `status`。
5. **同步文档**：更新 `docs/design/DESIGN.md` 第 9 节中关于 Pi 执行结束通知（`steer` 投递、中止/压缩补发与 `bash` 派发自动挂载）的说明。

### 验证与交付

- 使用本地可控执行者与扩展测试夹具覆盖所有场景。运行 `npm run typecheck`、`npm run build`、`node --test test/bridge-run.test.mjs test/bridge.test.mjs test/host-command.test.mjs`、全量 `npm test` 与 `npm run pack:check`。
- 真实模型与实机 Pi 复验按仓库约定另行取得授权；改动留在任务 Worktree 分支，不自行提交，交独立审查。

## 完成条件

### Requirement: Pi 工具与 Shell 派发均可靠、及时地将结果送回原会话

Pi 桥接统一覆盖 `knit_run` 与 Pi `bash`（含 `codemode` 嵌套调用），在空闲、忙时与压缩中止场景下都能将完成结果准确送回发起会话且不重复。

#### Scenario: Pi 工具与 Pi shell（含环境变量前缀和嵌套调用）派发均只唤醒发起会话

- GIVEN 同一项目有两个独立的 Pi 会话，执行者可在本地受控结束
- WHEN 发起会话分别通过 `knit_run`、Pi `bash`（带 `KNIT_AGY_BIN=...` 等环境变量前缀）以及带 `parentToolCallId` 的嵌套 `bash` 调用运行 `knit run start`，再结束当前轮
- THEN 每次都只有发起会话收到一次 `knit.run-ended`（`deliverAs: "steer"`、`triggerTurn: true`）并自动开启下一轮，另一会话不收通知
- AND `knit_run(start)` 回执明确提示无其他工作时可结束当前轮等待自动通知，通用 CLI `knit run start` 输出保持不变
- AND Pi 桥接追加等待提示后，嵌套的 `tools.bash` 仍返回原有结构化结果，调用脚本可照常读取 `output`、`exit_code` 和其他 Bash 结果字段

#### Scenario: 主会话忙时在安全工具边界及时收到结果

- WHEN 执行结果入账时，发起的 Pi 会话正在连续处理其他工具调用
- THEN 桥接以 `deliverAs: "steer"` 投递 `knit.run-ended`，当前工具批次的结果正常返回，会话在下一个工具调用边界及时处理完成结果

#### Scenario: 排队通知遭遇中止或在线压缩清队列后自动补发且不重复

- WHEN `knit.run-ended` 以 `steer` 发出后尚未触发 `message_end`，会话因 `abort` 或在线压缩被清空队列
- THEN 在 `agent_settled`（`aborted: true`）或 `session_compact` 后，桥接检测到该通知未落盘且不在当前分支中，自动补发一次
- AND 一旦 `message_end` 确认落盘，后续再次中止或压缩不再重复补发

#### Scenario: 并行审查、失败、取消、快速完成与异常退出均正确处理

- WHEN 覆盖并行审查先后结束、成员失败、单成员取消、通过 `knit_run` 或 `bash` 成功取消整批、执行在等待前已快速完成，以及 worker 进程意外退出
- THEN 普通完成与部分失败均在整批入账后合并通知一次，列出各成员结论或失败原因及已有报告路径；快速完成可立即通知；worker 意外退出时返回异常状态与 `run cancel` 提示
- AND 取消单个成员后继续等其余成员；成功取消整批（含通过 `bash` 运行整批 `knit run cancel`）时停止等待且不再发送完成通知

#### Scenario: 会话关闭或重载后停止等待并清理状态

- WHEN 执行运行期间或存在未确认通知时触发 `session_shutdown`
- THEN 桥接停止所有 `knit run wait` 子进程并清理内存待确认表，后续不再向该会话发送通知

## 待澄清

## 相关资料

- `assets/templates/pi/extensions/knit.ts` — Pi 桥接源模板与现有通知实现
- `src/application/host-command.ts` — Shell 命令 AST 解析与钩子检查
- `src/cli/knit.ts` — `knit hook pi tool-call` 入口
- `src/application/run-control.ts` — 现有 `waitRun` 与 `cancelRun` 逻辑
- `docs/design/DESIGN.md#9-命令与工具` — 现行 Pi 执行结束通知与工具说明
- `test/bridge-run.test.mjs` — 现有 Pi 桥接派发、并行与通知测试
- `test/bridge.test.mjs` — 现有 Pi 桥接工具与 `bash` 钩子测试
- `test/helpers/bridge.mjs` — Pi 桥接测试夹具
- `.knit/tasks/archive/2026-11/11-22-antigravity-cli-live-acceptance/evidence.md` — Pi 派发 Antigravity 后自动续跑实机记录

## 结果

五组完成条件全部满足，独立复审 r-66f93e3eb856 通过。Pi 工具、直接 Bash 与 codemode 嵌套 Bash 派发的执行只通知发起会话。空闲时开启下一轮，忙时在当前工具批次结束后投递。压缩或中止清掉的通知可补发并去重。并行、取消、快速完成、异常退出与会话关闭均按约定处理。返工修复了 Bash 等待提示导致嵌套调用丢失结构化返回值的回归。主会话通过 Pi 1.7.0 实际 Bash、嵌套调用和 codemode 离线复核，直接和嵌套派发保留原始 output、exit_code 等字段，失败返回退出码 1，两次成功各通知一次。实现阶段全量 npm test 共 684 项，677 项通过，0 项失败，7 项因缺少跨文件系统夹具跳过。独立复审定向 65/65 通过，类型、构建、打包与差异检查通过。按约定，真实模型与交互式 Pi 验收留待另行授权。
