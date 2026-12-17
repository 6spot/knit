---
id: k-c11affe36321
title: 修复 Antigravity 1.5.31 兼容缺口
status: delivered
stage: null
workflow: feature
verification: self
parent: null
dependsOn: []
priority: P1
createdAt: 2026-12-16T09:27:33.400Z
---

## 目标与范围

对照本机已升级的 Antigravity CLI（`agy 1.5.31`）核查 Knit 适配器，发现三处兼容性与边界缺口，需一次补齐并补强自动化回归：

1. **补齐沙箱外部定制文本源隔离清单**：
   - `agy 1.5.30` 起支持工作区及全局 `workflows.json` 定制清单，且 CLI 全局目录还会读取 `~/.gemini/config/global_workflows`、`~/.gemini/GEMINI.md`、`~/.gemini/AGENTS.md`、`~/.gemini/config/GEMINI.md`、`~/.gemini/config/AGENTS.md`。
   - 将 `workflows.json` 加入外部定制文本源（覆盖工作区 `{.agents,.agent,_agents,_agent}/workflows.json` 与 `~/.gemini/config/workflows.json`），并将上述全局 workflow 目录与全局规则文件纳入用户级外部定制文本源：
     - 环节未声明 `external` 能力时，macOS `sandbox-exec` 规则拒绝读取与写入这些路径及其符号链接指向的真实目标；
     - 环节声明 `external` 能力（含 `tools: all` 或省略 `tools`）时，允许读取这些文本源、仍拒绝写入，且不触发 `checkExternal` 启动源冲突阻断。
2. **对齐 Rex 窗格 `Stop` 钩子的失败终止原因枚举**：
   - `agy 1.5.31` 二进制的 `EXECUTOR_TERMINATION_REASON_*` 枚举中不存在 `MAX_STEPS_EXCEEDED`，对应的上限终止枚举为 `MAX_INVOCATIONS`、`MAX_FORCED_INVOCATIONS` 和 `MAX_TOKEN_BUDGET_EXCEEDED`。
   - 更新窗格 `Stop` 钩子对 `terminationReason` 的失败判定：当 `payload.error` 为空但 `terminationReason` 为上述上限枚举时，立即按执行出错结算，同时保留对 `ERROR`、`TERMINAL_CUSTOM_HOOK`、`MAX_STEPS_EXCEEDED` 的失败判定、对取消类原因（`USER_CANCELED` 等）的忽略以及对 `NO_TOOL_CALL` 的正常交报处理。
3. **修正运行中服务错误日志的来源文件名匹配**：
   - 核查本机真实 `agy` 运行日志，`agent executor error: generating and executing: transport error (...)` 实际由 `errorreport.go` 输出，当前 `dedicatedLog` 仅匹配 `executor.go` 会导致真实重试场景下的 30 秒中途服务错误提醒漏触发。
   - 放宽专属 `cli.log` 中服务错误行的 Go 源文件名匹配，同时识别 `errorreport.go` 与 `executor.go`（仍严格要求 `E` 级 glog 行头、`generating and executing: transport error (<Code>, HTTP <4xx|5xx>): ...` 完整结构，防止用户输入或工具输出仿写日志误触发）。

涉及模块：`src/adapters/antigravity/`（`isolation.ts`、`execution.ts`、`activity.ts`）、`test/antigravity.test.mjs`，以及按需同步的 `docs/design/DESIGN.md`。

范围外与延后项：
- 不处理 `~/.gemini/config/sidecars/`（沿用已有决定，仅 Antigravity App 启用，CLI 未加载）。
- 不修改 `.knit/workflow.yaml`（受保护路径，注释示例中的旧模型名由主会话按需另行处理）及主会话插件模板。
- 不在本任务中调用真实模型；`agy 1.5.31` 端到端真机复验见独立任务 `Antigravity 1.5.31 真实模型端到端复验（k-62757657b92f）`。

## 完成条件

### Requirement: 按环节能力隔离新增的外部定制文本源

Antigravity 执行者外层 macOS 沙箱须将工作区与用户级 `workflows.json`、`~/.gemini/config/global_workflows`、`~/.gemini/GEMINI.md`、`~/.gemini/AGENTS.md`、`~/.gemini/config/GEMINI.md` 和 `~/.gemini/config/AGENTS.md` 按文本定制源统一管控。

#### Scenario: 受限执行者无法读写新增外部定制文本源
- GIVEN 环节未声明 `external` 能力，测试工作区或测试主目录中存在上述新增路径（含普通文件/目录及符号链接指向的真实目标）
- WHEN 执行者在沙箱内尝试读取或写入这些路径或其链接目标
- THEN 读取和写入均被沙箱拒绝

#### Scenario: 授权执行者可读不可写且不阻断启动源预检
- GIVEN 环节声明 `external` 能力（或 `tools: all` / 省略 `tools`），且工作区与主目录仅配置了上述新增文本源（无外部 MCP、插件或非 Knit 钩子）
- WHEN 执行派发预检并在沙箱内读写这些路径
- THEN 外部工具预检通过
- AND 执行者可读取这些路径，写入（含符号链接真实目标）仍被沙箱拒绝

### Requirement: 窗格 Stop 钩子识别 1.5.31 上限终止枚举

Rex 窗格执行者在 `Stop` 钩子收到 `agy 1.5.31` 的上限终止原因时，即使 `payload.error` 为空，也须判定为执行失败而非静默放行。

#### Scenario: 窗格触及调用次数或 Token 上限时立即报错结算
- GIVEN Antigravity 窗格执行者已激活且 `fullyIdle` 为 `true`，`payload.error` 为空
- WHEN `Stop` 钩子收到 `terminationReason` 为 `MAX_INVOCATIONS`、`MAX_FORCED_INVOCATIONS` 或 `MAX_TOKEN_BUDGET_EXCEEDED`
- THEN 会话立即以执行失败结束并保留对应的终止原因

#### Scenario: 保留原有取消与正常完成判定
- GIVEN Antigravity 窗格执行者已激活且 `fullyIdle` 为 `true`
- WHEN `Stop` 钩子收到 `USER_CANCELED` 或 `NO_TOOL_CALL`
- THEN 取消原因仍被忽略返回空对象，`NO_TOOL_CALL` 仍按原逻辑从原生转录提取最终报告

### Requirement: 专属日志识别 errorreport.go 输出的服务错误

等待期间的运行中服务错误观察须兼容 `agy` 实际由 `errorreport.go` 打出的传输错误日志，同时保持对伪造或非结构化日志的防误判边界。

#### Scenario: 识别 errorreport.go 与 executor.go 的真实传输错误
- GIVEN 当前尝试的专属 `cli.log` 追加了 `E` 级 glog 格式的 `errorreport.go:<行号>] agent executor error: generating and executing: transport error (InvalidArgument, HTTP 400): ...`（或省略 `agent executor error: ` 前缀，或来源为 `executor.go`、状态码为 4xx/5xx）
- WHEN 活动观察器轮询专属日志
- THEN 记录对应的服务错误状态码并按既有 30 秒恢复窗口触发中途提醒

#### Scenario: 排除非允许来源或仿写错误行
- GIVEN 专属 `cli.log` 中出现其他源文件名、`I`/`W` 级日志、非 `4xx`/`5xx` 状态码或不符合传输错误结构的日志行
- WHEN 活动观察器轮询专属日志
- THEN 不记录服务错误，不触发服务错误中途提醒

验证要求与交付：
- 在 `test/antigravity.test.mjs` 补充覆盖上述全部场景的自动化测试（含真实 macOS `sandbox-exec` 读写校验、窗格 `Stop` 枚举校验与专属日志服务错误识别测试）。
- 运行 `npm run typecheck`、`npm run lint`、`npm run build`、`node --test test/architecture.test.mjs`、`node --test test/antigravity.test.mjs`，并因涉及沙箱与隔离核心链路补跑全量 `npm test` 全部通过。
- 改动在当前工作区由主会话直接实现并自查（用户已确认将原 `independent` 改为 `self`），不提交、不触碰主工作区已有无关未提交改动、不修改受保护路径；完成后向用户汇报并等待后续交付决定。

## 待澄清

无。

## 相关资料

- `.knit/standards/run-observation.md` — 核对专属日志服务错误归属、防仿写边界与中途提醒约定。
- `src/adapters/antigravity/isolation.ts` — 核对 `TEXT_SOURCES`、`HOME_EXTERNAL`、`WORKSPACE_EXTERNAL`、`sandboxProfile` 与 `checkExternal` 的路径分类与沙箱规则。
- `src/adapters/antigravity/execution.ts` — 核对窗格 `Stop` 钩子对 `terminationReason` 与 `payload.error` 的失败判定。
- `src/adapters/antigravity/activity.ts` — 核对 `dedicatedLog` 对专属 `cli.log` 服务错误行的正则匹配与 `record.serviceError` 上报。
- `test/antigravity.test.mjs` — 核对现有沙箱隔离、窗格 `Stop` 钩子与中途服务错误提醒测试写法并补充回归。
- `docs/design/DESIGN.md#74-antigravity-工具隔离` — 核对 Antigravity 工具隔离边界说明并在需要时同步。
- `docs/design/DESIGN.md#92-等待期间的中途提醒` — 核对等待期间服务错误提醒的行为约定。

## 结果

已按用户确认以自查方式在主会话完成三处 Antigravity 1.5.31 兼容修复，未触碰主工作区已有 9 个无关未提交改动，未提交。1) src/adapters/antigravity/isolation.ts 将工作区及全局 workflows.json、~/.gemini/config/global_workflows、~/.gemini/{,config/}{GEMINI,AGENTS}.md 纳入外部定制文本源，未声明 external 时沙箱拒绝读写（含符号链接目标），声明 external 时可读不可写且不阻断 checkExternal；2) src/adapters/antigravity/execution.ts 窗格 Stop 钩子补充识别 MAX_INVOCATIONS、MAX_FORCED_INVOCATIONS、MAX_TOKEN_BUDGET_EXCEEDED，同时保留原错误、取消与 NO_TOOL_CALL 语义；3) src/adapters/antigravity/activity.ts 专属 cli.log 服务错误行改为同时匹配 executor.go 与 errorreport.go 并保持严格前缀与结构防仿写；4) docs/design/DESIGN.md 第 7.4 与 9.2 节已同步；5) test/antigravity.test.mjs 补充了覆盖全部 6 个场景的回归测试。验证通过：npm run typecheck、npm run lint（70 文件零报错）、npm run build、node --test test/architecture.test.mjs test/antigravity.test.mjs（133/133 通过）及全量 npm test（822 项：815 通过、0 失败、7 跳过）。
