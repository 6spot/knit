---
id: k-da11c8fb7b57
title: 适配 Antigravity 1.5.25 的 PreToolUse fail-open 变更
status: delivered
stage: null
workflow: feature
verification: independent
parent: null
dependsOn: []
priority: P1
createdAt: 2026-12-05T13:19:48.333Z
---

## 目标与范围

Antigravity CLI（`agy`）1.5.25 将 `hooks.json` 中用户与工作区 `PreToolUse` 钩子的执行错误（非零退出码、缺失可执行文件、超时、非法 JSON 或无法识别的 `decision`）从 fail-closed 改为 fail-open。为了在 `agy 1.5.25+` 下维持 Knit 执行者的安全隔离门禁，需要完成以下两项调整：

1. **恢复执行者 `PreToolUse` 钩子的 fail-closed 语义**：
   - 在 `src/adapters/antigravity/client.ts` 的 `hook` 入口中，当事件为 `PreToolUse` 且发生异常路径时——包括无法连接 Broker Unix Socket、连接中途断开、Broker 返回带 `error` 字段的错误对象、响应为空或非法 JSON、缺少有效 `decision`、客户端读取输入或处理抛出异常，以及等待 Broker 回执超时——不得仅以非零退出码结束，而必须向 `stdout` 输出合法 JSON `{"decision":"deny","reason":"Knit：..."}`（含具体失败原因），并以**退出码 `0`**退出（错误诊断可继续输出到 `stderr`）。
   - 为 `PreToolUse` 钩子客户端增加小于 AGY 侧钩子超时（`execution.ts` 当前为 10 秒）的内部超时保护（如默认 8 秒，并保留便于自动化测试快速验证超时分支的方式），避免被 AGY 超时强杀后触发 fail-open。
   - 非 `PreToolUse` 事件（如 `SessionStart`、`Stop`）保持原有错误处理语义（失败时返回非零退出码，不输出 `PreToolUse` 拒绝回执）。
2. **修复 `AgyBroker` 在 `PreToolUse` 中覆盖 `handle` 拒绝结论的缺陷**：
   - 在 `src/adapters/antigravity/broker.ts` 中，收到 `PreToolUse` 钩子请求并调用 `this.handle(request.event, payload)` 后，若 `handle` 已明确返回 `decision: "deny"`（例如 `execution.ts` 检测到恢复对话 ID 不匹配），应直接返回该 `deny` 响应，不得再调用 `this.gate(payload)` 覆盖为放行。
3. **同步设计说明**：
   - 若 `docs/design/DESIGN.md` 第 7.4 节涉及 Antigravity 隔离钩子异常时的拒绝机制，同步补充说明。

涉及模块：`src/adapters/antigravity/`（`client.ts`、`broker.ts`，必要时 `execution.ts`）、`test/antigravity.test.mjs`、`docs/design/DESIGN.md`。

范围外与延后项：
- 不改动 Antigravity 主会话插件钩子（`src/adapters/antigravity/host-hook.ts`、`assets/templates/agents/plugins/knit/`）：主会话 `PreToolUse` 仅做 `knit` 命令环境变量改写，不承担隔离拦截。
- 不在本任务内调用真实模型；以下两项留待后续单独的真实模型验收任务复核：
  - `agy 1.5.25` 下 `broker.ts` 返回 `decision: "auto_approve"` + `overwrite` 转发 `run_command` 的实机核验；
  - `agy 1.5.24+` 敏感路径内置保护（`.env` / `.vscode` 等）在受限执行者读写场景下的实机表现。

## 完成条件

### Requirement: 执行者 PreToolUse 钩子异常时显式拒绝

当 Antigravity 执行者的 `PreToolUse` 钩子客户端无法从 Broker 取得有效放行/门禁结果时，必须以退出码 `0` 输出合法的 `deny` JSON，确保在 `agy 1.5.25+` 的 fail-open 策略下仍保持 fail-closed 拦截。

#### Scenario: Socket 异常或 Broker 错误回执
- GIVEN 执行者钩子客户端以 `hook PreToolUse` 启动，且 Broker Socket 不可达、中途断开、返回 `{ "error": "..." }` 或返回非 JSON／缺少 `decision` 的回执
- WHEN 钩子客户端完成处理并退出
- THEN 进程退出码为 `0`
- AND `stdout` 输出合法 JSON，其 `decision` 为 `"deny"` 且 `reason` 以 `"Knit："` 开头并包含失败原因

#### Scenario: Broker 响应超时
- GIVEN 执行者钩子客户端以 `hook PreToolUse` 启动，且 Broker 长时间不返回回执超过客户端内部超时阈值（低于 AGY 10 秒钩子超时）
- WHEN 内部超时触发
- THEN 钩子客户端在 AGY 强杀前主动结束，退出码为 `0`
- AND `stdout` 输出合法 JSON，其 `decision` 为 `"deny"` 且 `reason` 以 `"Knit："` 开头并说明超时原因

#### Scenario: 非 PreToolUse 钩子保持原有错误语义
- GIVEN 执行者钩子客户端以 `hook SessionStart` 或 `hook Stop` 启动，且 Broker 不可达或返回 `{ "error": "..." }`
- WHEN 钩子客户端完成处理并退出
- THEN 进程以非零退出码退出，且不在 `stdout` 输出 `PreToolUse` 的 `deny` 回执

### Requirement: PreToolUse 保留会话钩子返回的拒绝结果

当会话层 `hook` 处理函数已判定拒绝当前 `PreToolUse` 调用时，Broker 不得用工具门禁结果覆盖该拒绝结论。

#### Scenario: 恢复对话 ID 不匹配时拒绝工具调用
- GIVEN `AgyBroker` 收到合法鉴权的 `PreToolUse` 请求，且注入的 `handle` 回调返回 `{ decision: "deny", reason: "恢复的对话 ID 不匹配" }`
- WHEN `AgyBroker` 处理该请求（即使所调用工具本身符合 `gate` 的放行条件，如 `update_steps` 或 Worktree 内 `read_file`）
- THEN `AgyBroker` 直接返回该 `deny` 响应，而不返回 `allow` 或 `auto_approve`

验证要求与交付：
- 在 `test/antigravity.test.mjs` 新增上述场景的自动化测试，覆盖真实子进程调用 `client.js hook PreToolUse` 的各错误/超时路径及 `AgyBroker` 保留 `handle` 拒绝响应路径。
- 运行 `npm run typecheck`、`npm run build`、`node --test test/antigravity.test.mjs` 及全量 `npm test` 全部通过（涉及隔离与受保护路径核心链路，须跑全量测试并由独立审查者复核）。
- 改动在独立 Worktree 的任务分支上完成；独立审查通过后由主会话向用户汇报结果并征得授权交付。

## 待澄清

无。

## 相关资料

- `src/adapters/antigravity/client.ts` — 核对 `hook` 子命令的 socket 连接、响应解析、错误退出及超时处理入口。
- `src/adapters/antigravity/broker.ts` — 核对 `accept` 中 `PreToolUse` 对 `this.handle` 与 `this.gate` 的串联顺序及错误回执格式。
- `src/adapters/antigravity/execution.ts` — 核对 `hooks.json` 中 `timeout: 10` 配置以及 `hook()` 返回 `deny` 的场景。
- `src/adapters/antigravity/protocol.ts` — 核对 `permissionError` 对 `Knit：` 前缀的匹配逻辑，确保新拒绝原因能被正确识别为权限阻塞。
- `test/antigravity.test.mjs` — 核对现有 `AgyBroker` 与隔离钩子测试写法并补充回归测试。
- `docs/design/DESIGN.md#74-antigravity-工具隔离` — 核对第 7.4 节 Antigravity 工具隔离说明并在需要时同步更新。

## 结果

4 个验收场景均经独立审查通过（r-9589677588bb，verdict: pass）。执行者 PreToolUse 客户端在输入非法、Socket 异常、Broker 错误或无效回执及超期（默认 8 秒，低于 AGY 10 秒超时）时均以退出码 0 输出 Knit：开头的显式 deny JSON，SessionStart/Stop 保持原非零退出语义；AgyBroker 对 PreToolUse 保留会话层 deny 不再被 gate 覆盖；DESIGN.md 第 7.4 节已同步。独立审查由本机 agy 1.5.25 完成并实机验证了 auto_approve + overwrite 转发；主会话非沙箱复跑 Worktree 的 npm run typecheck、npm run build 及全量 npm test（754 项：744 通过、0 失败、10 跳过）全部通过。
