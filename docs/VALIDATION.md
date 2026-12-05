# 验证记录

每节列出实测环境、观察结果和当次验收的边界。可用 `git ls-tree -r --name-only <提交号>` 查找含该节名称的原始记录目录，再用 `git show <提交号>:<文件路径>` 阅读原文。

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
