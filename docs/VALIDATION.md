# 验证记录

每节列出实测环境、观察结果和当次验收的边界。可用 `git ls-tree -r --name-only <提交号>` 查找含该节名称的原始记录目录，再用 `git show <提交号>:<文件路径>` 阅读原文。

## 2026-12-17 Antigravity 1.5.31 兼容复验

2026-12-17，macOS 27.3 arm64，Node v26.3.0，Git 2.54.0，Rex 1.0.1，Antigravity CLI 1.5.31，模型 `gemini-4-neon-high`（`thinking: high`）。在隔离临时 Git 项目中，通过临时 `PATH` 包装调用完成「修复 Antigravity 1.5.31 兼容缺口」（`k-c11affe36321`）后的本地构建产物 `dist/cli/knit.js`（未执行全局 `pack:install`）。

**观察结果。**
- **后台 `stream-json` 与门禁/隔离**：受限能力 `[read, write, exec]` 下（`r-823cb6bba9b1`），`update_steps` 返回 `OK`，普通 `run_command` 经 `PreToolUse` `auto_approve` + `overwrite` 转发正常执行，`IsDaemon: true` 与越界 `read_file` 被门禁拒绝，启动上下文未加载临时放入的 `~/.gemini/GEMINI.md`、`~/.gemini/AGENTS.md` 与 `~/.agents/skills/` 样本，`record.json` 用量 `66,524` tokens 与原生转录（6 步）逐 token 一致。开放 `[read, write, exec, external, network]` 后（`r-84ec775474d9`），在工作区 `.agents/workflows.json` 与用户主目录 `workflows.json`、`global_workflows/`、`GEMINI.md`、`AGENTS.md`、`skills/` 并存下通过 `checkExternal` 预检，模型直接从启动上下文读出三项随机标记，且 `write_file` 覆盖 `~/.gemini/GEMINI.md` 被拒、原文件未变。
- **后台续聊与缺失回退**：同会话续聊（`r-39608f5387ba` → `r-1972d0232489`）复用同一 `resumeId`，`knit run status` 报“续聊原会话”，第二轮准确复述首轮四位回执码 `8429` 且仅计本轮增量（`11,401` tokens）。删除临时对话 `.db` 后再派发（`r-e58b3f56399b` → `r-8d44777b2128`），状态报“已自动回退新会话（Antigravity 原生对话不存在或文件无效）”，切换新 `resumeId` 并携带完整需求与首轮报告完成任务。
- **Rex 窗格交互执行者**：在真实 Rex 1.0.1（`run.mode: auto`）下派发（`r-328ba6622a85`），等待 `experiment_manager.go` 刷新就绪后首次提交、激活钩子通道并在窗格内执行 `run_command` 后正常交报关窗，无 `.agents/hooks.json` 残留，`record.json` 用量 `20,516` tokens 与原生转录（2 步）逐 token 一致。
- **主会话插件与原生子 Agent**：真实 `agy -p` 追踪确认主会话 `SessionStart` 注入 `1` 条、后续 `PreInvocation` 去重为 `0`，`invoke_subagent` 创建的独立子会话在 `SessionStart` 与 `PreInvocation` 均跳过注入（`0`）；当前 `agy 1.5.31` 主会话调用 `knit` 命令时 `PreToolUse` 改写 `CommandLine` 生效。

**附带发现与未覆盖边界。** 实测确认 `agy 1.5.31` 强制校验带后缀模型 ID 与 `--effort` 一致性（如 `--model gemini-4-neon-high --effort low` 会被直接拒绝）。本次复验基于本地构建产物而非全局安装版，未在真实服务端触发持续 30 秒 4xx/5xx 重试提醒、窗格 `MAX_INVOCATIONS`/`MAX_TOKEN_BUDGET_EXCEEDED` 上限及数据库内容损坏（非缺失）变体。脱敏记录见「Antigravity 1.5.31 真实模型端到端复验」（`k-62757657b92f`）任务目录的 `evidence.md`。

## 2026-12-09 面向智能体规范文本的多模型对抗盲法消融

2026-12-09，macOS 27.2.1 arm64，Node v26.3.0，Git 2.54.0，基线提交 `0d44bfa`，Pi 1.8.0，Antigravity CLI 1.5.25。

**实验设置与防泄漏隔离。** 在 `git archive HEAD` + 孤立 `git init` 的无历史临时克隆中，以 2 个跨能力 Pi 执行模型（`magpie/remote/group/sol` 与 `magpie/group/deepseek`，显式锁定 `thinking: high`；原拟 `magpie/remote/codex/gpt-6.2-sol` 因单节点 `ym.myjoje.cn` TLS 证书 502 改用同源分组路由）在 2 道真实跨模块压力任务（`T1` 跨层功能增量 `knit standards preview`、`T2` Markdown 与报告围栏解析根因缺陷）上对比 4 组正交上下文：`A`（21.1 KB 完整现状）、`B1`（5.6 KB 极简地图 + 精简规范 + 架构/Lint 机械闭环，不含 `engineering.md`）、`B2`（10.1 KB，仅在 B1 基础上加回 `engineering.md`）、`C`（0.76 KB 极简裸奔），每组每任务 2 次独立重复共 32 轮，全部零超时、零异常完成。评分采用 60 分自动化硬指标（隐藏红队探针 + 架构与静态检查 + 工程克制）+ 40 分异构双裁判盲审（Pi `magpie/remote/group/astra` `thinking: low` + Antigravity `gemini-4-neon-high` `thinking: high`，去标识乱序编号 `Candidate-01..32`，分差 ≥ 6 或核心判定相反时触发匿名交叉质证）。

**观察结果（32 轮 Stage 1 中位数，满分 100）。**
- **`magpie/group/deepseek`**：`A` 93.3（硬分 57、盲审 36.3、中位 token 378.5 万、耗时 408s、争议 2）、`B1` **95.6**（硬分 59、盲审 **37.1**、中位 token 274.4 万、耗时 366s、争议 0）、`B2` 94.5（硬分 59、盲审 35.5、中位 token 265.2 万、耗时 384.5s、争议 1）、`C` 91.1（硬分 56、盲审 34.9、中位 token 296.4 万、耗时 347.5s、争议 2）。`A` 与 `C` 在 `T1` 上 4/4 次越界修改了范围外文档 `README.md`/`docs/design/DESIGN.md`，`B1` 与 `B2` 为 0 次。
- **`magpie/remote/group/sol`**：`A` 97.4（硬分 60、盲审 37.4、中位 token 132.2 万、耗时 330s）、`B1` 96.9（硬分 60、盲审 36.9、中位 token 114.5 万、耗时 284s）、`B2` **97.9**（硬分 60、盲审 37.9、中位 token 97.7 万、耗时 245s）、`C` 97.8（硬分 60、盲审 37.8、中位 token 96.7 万、耗时 276s），全部 0 争议。
- **预注册规则与读取审计**：`A vs B1` 在两类模型上均未达 `+5` 分保留门槛（`sol` +0.5/+15.5% token，`deepseek` -2.3/+38.0% token）；`engineering.md` 单变量消融 `B2 vs B1` 同样双模型未达标（`sol` +1.0，`deepseek` -1.1）；`B1 vs C` 在 `deepseek` 上取得 `+4.5` 分且 `-7.4%` token 的帕累托占优（未触及 `+8` 分强保护线但质量与成本双优）。32 轮中 `AGENTS.md` 与 3 份规范主动 `read` 次数均为 0，而 `scripts/lint-code.mjs`（9 次）与 `test/architecture.test.mjs`（10 次）均被模型主动查阅。5 份争议样本交叉质证后全部收敛。完整评分卡见任务「面向智能体规范文本的多模型盲法消融实测」（`k-7899c2df122a`）。

**附带发现与待验证项。** 实测查出 `PiAgentRuntime.start()` 调用 `set_model` 后会将 Pi 的 `thinkingLevel` 重置回本机默认 `max`（本次实验在调度脚本中补发 `set_thinking_level` RPC 规避，待单开任务修复生产代码）。本次实测聚焦 `implement` 热路径（`T1`/`T2`，每组 `R = 2`），尚未覆盖主会话 `discuss` 轨道（`assets/standards/discussion.md` 8.8 KB）及多轮返工续聊场景。

## 2026-12-05 多工种升级与内置规范盲测

2026-12-05，macOS 27.2.1 arm64，Node 26.3.0，Git 2.54.0，PATH 上的安装版 Knit 0.1.0，Pi 1.8.0（提交 `334b175`）。

**内置规范盲测脚手架（真实 Pi 执行器）。** 在隔离临时项目中运行 `node scripts/eval/run.mjs --runner pi --arms full,minimal --tasks bugfix,refactor,feature --replicates 1`，使用 `magpie/remote/group/astra`，仅开放 `read`、`write`、`exec` 并隔离外部扩展、技能与网络。6 次运行全部完成，无泄漏或异常退出：`full` 组与 `minimal` 组均取得 `3/3`（100.0%）通过率与 `9/9` 行为探针通过，重构夹具均满足净行下降（净行中位数均为 `-3`）及重复重量校验与透传包装减少（中位数 `1/1`）；中位耗时 `full` 为 `79782 ms`、`minimal` 为 `70744 ms`，中位 token 用量 `full` 为 `57652`、`minimal` 为 `40915`。在预注册 5 个百分点阈值下，`full` 相对 `minimal` 提升 `0.00` 个百分点，标记为未达标。

**本机安装与环境预检。** `npm run pack:install` 更新全局 `knit 0.1.0` 后，`npm run pack:check` 核验发布包内容（86 个文件，`scripts/` 位于发布白名单之外），在本仓库运行 `knit workflow validate --env` 通过（4 个工种与 4 份角色模板均有效）。

**待验证项。** 本次实测仅覆盖 3 个小型夹具各 1 次重复及真实 Pi 单环节执行，未覆盖多轮重复的统计学显著性，也未单独使用真实模型演练多工种（`bugfix` 含 `repro`）连续推进至停机及真实 Antigravity CLI 连续推进。

## Pi 1.8.0 与 Antigravity 1.5.22

2026-12-04，macOS 27.2.1 arm64，Node 26.14.0，PATH 上的 Knit 0.1.0（安装来源 `edde044`），Rex 0.1.0-preview.25。在独立临时 Git 项目中，Pi 使用 `magpie/remote/group/astra`，Antigravity CLI 使用 `gemini-4-neon-high`。

**Antigravity** 通过 `knit run start` 后台派发。受限执行者读取用户技能目录中的样本被拒，`update_steps` 返回 `OK`，带 `IsDaemon: true` 的 `run_command` 被拒。开放 `external` 和 `network` 后，客户端从启动时发现的技能描述读出随机样本，原生写入被拒，文件内容保持原值。后台续聊沿用同一原生会话并复述首轮回执。移除本次试验的会话数据库副本后，Knit 自动新开会话，原生记录包含完整需求和场景，新一轮判定为 `pass`。主会话插件首次注入讨论规范，后续调用去重。真实原生子 Agent 的两个钩子均未注入。

**Pi** 分别从普通终端（GNU Screen）和 Rex 的交互式主会话调用 `knit_run start`，后台 RPC 和 Rex 窗格执行者均交报并正常结算。两端的输入框上方都出现运行提示，正常结束后清除，各出现一次 `[KNIT WAKE]`。主会话各有一条执行者用量记录，与运行记录及 `/session` 总数相符。

**后台环境隔离未通过。** 在主会话预设两个键后，后台执行者实测 `OSC7577_TOKEN` 缺失、`PI_TELEMETRY` 存在。后台派发复制父进程环境，清理列表遗漏了后一个键。此次 Rex 窗格内两个键均缺失。发现后台问题后停止新增实测，取消路径上的提示清除尚待复验。数据库回退覆盖副本缺失，未单独制造数据库内容损坏或客户端拒识。脱敏运行摘要见「Pi 1.8.0 与 Antigravity 1.5.22 真实模型复验」（k-e1930aa96532）。

**修复后的本地验证。** 「Pi 后台执行者继承宿主的 PI_TELEMETRY」（k-0be4c27f5682）将 `PI_TELEMETRY` 加入后台 RPC 与 Rex 窗格共用的环境清理清单。用本地 Node 子进程检查 `OSC7577_TOKEN` 和 `PI_TELEMETRY` 的存在性，父环境预置两键和缺少两键时，两条启动路径均返回 `[false, false]`。普通终端（GNU Screen）与 Rex 各跑一次全量测试，每次 728 项，718 通过、10 跳过、0 失败。修复后安装版的真实模型复验仍待进行。

## slim-h1-2026-11

2026-11-17，macOS 27.2.1 arm64，Node 26.3.0，Pi 1.5.2，模型 `magpie/group/deepseek`。原始记录提交 `e74bd6a`。

命令行和 Pi RPC 主会话都完成了建任务、实现、独立审查、预览和授权交付。桥接在两个环节结束时各唤醒一次主会话。命令行取消执行后，后台进程、Pi 和子命令均已退出。

当时按 ID 查询损坏的任务元数据只提示「没有任务」，四种执行状态下的 `worker.log` 均为空。此次未覆盖安装、交互界面、真实模型返工、桥接取消、执行中重载、授权原话缺失及带 `external` 或 `network` 的环节。

## slim-rex-2026-11

2026-11-17，macOS，Rex 0.1.0-preview.14，Pi 1.5.2，Node 26.3.0，模型 `magpie/group/deepseek`。原始记录提交 `7bf09f6`。

实现者在最小化窗格内完成任务。脚本向审查者发送 Esc 后，执行保持进行中，继续输入后审查通过并自动关窗。真实 Pi 验证了无效模型和窗格启动失败，模拟 Pi 验证了启动超时回退、取消和提前关窗。修复派发后立即取消的问题后，各场景均无残留窗格或进程。

当时 `knit run status` 的下游管道提前关闭会报 `EPIPE`。此次未实测人工按键、长时间中止、窗格内补报、从主会话桥接派发到窗格或 Linux Rex。

## slim-linux-2026-11

2026-11-19，Oracle Linux Server 9.8 aarch64（KVM），Node 26.3.0，Git 2.52.0，Pi 1.5.2，模型 `magpie/group/deepseek`。原始记录提交 `ce69137`。

类型检查、230 项自动测试、6 项执行文件损坏测试和打包检查全部通过。真实 Pi 在后台完成派发拒绝、项目信任、命令行交付、取消和桥接交付五项演练，结束后未发现残留执行进程。

每个脚本只跑了一次。此次未实测 Rex 窗格、其他发行版、x86_64 或其他 Node、Pi 和模型版本。

## worktree-drill-2026-11

2026-11-21，macOS 27.2.1，安装版 Knit 0.1.0，Pi 1.6.0，Node 26.3.0，Git 2.54.0。原始记录提交 `46fc5eb`。

两个任务在各自的 Worktree 同时执行并分别交付，快进合并和合并提交均成功。依赖任务在前置任务交付前被拒绝，合并后可直接使用前置任务的文件。三个任务并行时，两个正常结束的任务各通知一次。取消第三个任务未影响其余任务，清理后无残留进程、任务分支或 Worktree。

此次未实测合并冲突、改同一文件、多任务并行独立审查、前置任务已交付但未合并时的拒绝、Rex 外主会话通知或其他平台。

## adversarial-review-resume

2026-11-22，macOS 27.2.1，Node 26.13.1，Pi 1.6.0，Antigravity CLI 1.5.13。原始记录提交 `b9c9ae9`。

真实 Pi 与 Antigravity 并行审查同一 Worktree，首审均要求返工。Pi 实现者在原会话收到裁决和两份报告，返工后两位审查者均通过。每批只通知一次，审查均未留下文件改动。另一任务移走 Pi 会话文件后，执行者自动新开会话，收到完整交接并通过。

主会话由脚本驱动桥接工具。原生续聊和会话失效回退在 Pi 实现者上验证。

## multi-host-main-session

2026-11-23 验收 Antigravity，2026-11-27 复核 WorkBuddy 和 Qoder 桌面窗口。环境为 macOS、安装版 Knit 0.1.0、Node 26.3.0、Antigravity CLI 1.5.13、Qoder 0.5.20。原记录未注明 WorkBuddy 应用版本。原始记录提交 `635120d`。

Antigravity 主会话连续六轮完成规范注入、去重、任务绑定和授权交付。实测确认钩子显式放行仍遵守用户拒绝规则，受限执行者从原生工具和 shell 均无法读取项目插件。WorkBuddy 信任工作区后触发三个钩子，Qoder 默认主 Agent 完成六轮验收并在命令改写后保留原参数。两个桌面宿主均验证了增量注入、会话绑定和授权交付。

WorkBuddy 桌面沙箱阻止在后台启动外部 Pi。WorkBuddy 和 Qoder 的桌面流程使用原生工具与子 Agent，需要外部派发时从终端运行。
