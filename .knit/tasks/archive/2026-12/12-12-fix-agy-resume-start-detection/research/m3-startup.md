# M3 的五次 Antigravity 续聊与一次新会话超时

取自 InvisKey 的 M3：修错、回溯、学习与资产管理（k-003d0cc2fc51）归档、Knit 运行目录和 Antigravity CLI 1.5.25 原生日志，并于 2026-12-12 补充核对原始 CLI 启动日志、`agy 1.5.29` 更新记录与本地沙箱参数验证。时间为 2026 年 UTC+8，原生对话 ID 仅保留前八位。下列摘录已去掉提示词、用户路径、命令参数和授权信息。

## 六次客户端启动

首行和次行属于同一个执行。按执行 ID 查运行目录中的 `worker.log`、`resume-id.txt` 和 `outcome.json`。CLI 文件名是 `cli-YYYYMMDD_HHMMSS.log`，表中日期和启动秒取自文件名。表内响应来自各对话的 `transcript_full.jsonl`，L 指文件行号。工具确认和终止取自 CLI 日志，末列是这两条日志的行号。

| 执行 | 尝试及对话 | CLI 启动 | 本轮 PLANNER_RESPONSE 的 created_at | 工具确认 | 终止信号 | CLI 行号 |
| --- | --- | --- | --- | --- | --- | --- |
| r-7e30a52fddb2 | 续聊 440056b8 | 12-09 21:20:34 | 21:20:39（L56，步骤 56） | 21:20:48 | 21:21:04 | 217/219 |
| r-7e30a52fddb2 | 回退新建 1f90561e | 12-09 21:21:05 | 21:21:14（L2，步骤 1） | 21:21:31 | 21:21:35 | 254/256 |
| r-c3a990c89c71 | 续聊 9270d207 | 12-09 23:21:38 | 23:21:49（L63，步骤 62） | 23:21:59 | 23:22:08 | 213/215 |
| r-15534f88e3ba | 续聊 2d14b011 | 12-09 23:34:34 | 23:34:42（L45，步骤 44） | 23:34:57 | 23:35:04 | 219/221 |
| r-249f16003ef2 | 续聊 a2625360 | 12-10 00:37:25 | 00:37:30（L26，步骤 25） | 00:37:42 | 00:37:55 | 221/223 |
| r-93a6c4ae48ed | 续聊 30ac81bf | 12-10 02:22:07 | 02:22:10（L91，步骤 90） | 02:22:22 | 02:22:37 | 216/218 |

六条响应的状态均为 `DONE`。`created_at` 表示这一步的创建时间，写盘时刻未核实。六次都在 30 秒内出现 `Surfacing tool confirmation`，此后客户端收到终止信号。另核对 `InvisKey/.knit/.runtime/runs/` 中全部 10 次含 `resume-id.txt` 与 `agy-hooks.json` 的 Antigravity 窗格续聊（含 12-07 4 次与 12-09/10 6 次），结果为 10/10 全部超时回退，无一次成功续聊。

## 首次失败的原文摘录

五份续聊的 `worker.log` 都出现相同的两行。

~~~text
会话模式：正在恢复原会话
会话模式：已自动回退新会话（等待 Antigravity 确认恢复的原生对话超时）
~~~

`r-7e30a52fddb2` 的 `cli-20261209_212034.log`、原生转录及新会话 `cli-20261209_212105.log` 摘录如下，时间精确到秒，对话 ID 已截短。

~~~text
21:20:34  L92   loaded 1 named hooks from 1 hooks.json file(s)
21:20:34  L98   Resuming conversation 440056b8…
21:20:37  L138  Timed out waiting for experiments to refresh
21:20:39  L149  Forwarding user message to conversation 440056b8…
21:20:39  转录 L54、L56  USER_INPUT DONE → PLANNER_RESPONSE DONE
21:20:40  L167  Experiments refreshed after login
21:20:48  L217  Surfacing tool confirmation: "Bash" at step 60
21:21:04  L219  Got signal terminated, shutting down

21:21:08  L127  Timed out waiting for experiments to refresh → Starting new conversation
21:21:11  L145  Timed out waiting for experiments to refresh
21:21:14  L171  Forwarding user message to conversation 1f90561e…
21:21:15  L187  Experiments refreshed after login
21:21:31  L254  Surfacing tool confirmation: "Bash" at step 2
21:21:35  L256  Got signal terminated, shutting down
~~~

这次的 `outcome.json` 最终记录「Antigravity 启动后 30 秒内未收到客户端事件，请检查 agy 登录状态和启动日志」。补跑 `r-57a9531a7dd5` 审查通过。其余四次按表中顺序均在新对话交回报告，结论分别为 `blocked`、`blocked`、`pass`、`pass`。

## 实证根因：实验配置刷新竞态导致整套钩子链未激活（12/12 严格对应）

对照全部 **6 次超时日志**（`212034`、`212105`、`232138`、`233434`、`003725`、`022207`）与 **6 次同期成功日志**（`202639`、`212500`、`232209`、`233505`、`003756`、`022237`），关键时序 12/12 无反例：

| 分组 | 日志样本（6 份） | `Experiments refreshed after login` 与 `Forwarding user message` 顺序 | 钩子与工具表现 |
| --- | --- | --- | --- |
| 6 次超时（5 续聊 + 1 新建） | `212034`、`212105`、`232138`、`233434`、`003725`、`022207` | `experiment_manager.go:56` 3 秒超时，**先 `Forwarding user message`，后 `Experiments refreshed`** | `SessionStart`、`PreInvocation`、`PreToolUse` 全未触发（无 `command_hook_executor` 日志）；首次调 `Bash` 即卡死在 `Surfacing tool confirmation: "Bash"` |
| 6 次成功（含 4 次回退新建 + 补跑 + 正常首跑） | `202639`、`212500`、`232209`、`233505`、`003756`、`022237` | **先 `Experiments refreshed after login`，后 `Forwarding user message`**（新建会话因多一步 `Starting new conversation` 额外获得约 2 秒缓冲） | 钩子正常激活（`session-file.txt` 与 `usage-start.json` 在 `Forwarding` 同秒写入），全程无 `Surfacing tool confirmation`，最终由 `Stop` 正常交回报告 |

由此推翻“只是 `SessionStart`/`PreInvocation` 迟到、会话其实在正常执行”的旧假设：

1. **受影响的不是单个启动钩子，而是整套 Knit 隔离控制面**：`PreToolUse` 未生效导致 `AgyBroker.gate()` 的权限门禁、`auto_approve` 与命令沙箱转发全部失效，执行者在最小化窗格内卡死于人工工具确认，且缺少 `Stop` 钩子亦无法交回报告。
2. **因此不能在无钩子回调时仅凭转录增量放行执行**：放行既会破坏工具隔离边界，又会让窗格在工具确认界面永久挂起。
3. **为何续聊 100% 触发而新会话偶发触发**：启动时 `fetch_config` 回退 CCPA 需约 4–6 秒才完成 `Experiments refreshed after login`。续聊跳过 `Starting new conversation` 只等 1 次 3 秒超时便抢发首条消息；新会话多走 1 次 3 秒等待通常刚好跨过 5 秒门槛，但在 `212105`（耗时 ~10 秒）时同样中招。

## Knit 当前代码行为与后续边界

- `src/adapters/antigravity/execution.ts` 已包含 `b74f366` 注册的 `SessionStart`、`PreInvocation`、`Stop`、`PreToolUse`。`prompt()` 在首次启动前设 30 秒计时器，仅当 `hook()` 收到回调（续聊需非空且匹配 `resumeId`）才清除计时器。
- 超时后 `startupError()` 标 `startupFailure: true`，`src/application/run-execute.ts` 自动删去上一尝试的 `session-file.txt` 并回退新会话；但报错文案仍是笼统的“等待 Antigravity 确认恢复的原生对话超时”或“请检查 agy 登录状态和启动日志”，未区分“从未启动”与“已产出本轮活动但钩子控制通道未激活”。
- 已检查 `agy 1.5.29`（2026-12-12 本机安装版）：
  - `agy changelog`（1.5.25 → 1.5.29）未提及修复 `experiment_manager` 3 秒超时与 `--prompt-interactive` 抢发消息的竞态；
  - 实测 `agy 1.5.29` 在 macOS `sandbox-exec` 下支持 `--log-file <temp>/cli.log`，可将单次尝试的完整 CLI 日志独占写入沙箱临时目录（未调用真实模型）。
  - `agy 1.5.29` 在真实模型续聊下是否仍复现该竞态尚**未核实**，真机调用模型需另行取得用户授权。

## 1.5.29 新会话的补充证据

2026-12-12，补记执行失败和回退前各次尝试的模型用量（k-9a35bf6dccea）的首次独立审查 `r-3151c4982c1f` 在窗格中新建会话。按启动秒与 Worktree 对应 `cli-20261212_110244.log`，以下均为 UTC+8，去除提示词、路径和对话标识。

| 时间 | CLI 行号 | 事件 |
| --- | --- | --- |
| 11:02:45.038 | 84 | 加载 hooks 文件 |
| 11:02:48.095 | 122 | 等待实验配置刷新超时 |
| 11:02:48.117 | 126 | 创建新对话 |
| 11:02:51.129 | 151 | 再次等待刷新超时 |
| 11:02:51.902 | 156 | 转发用户消息 |
| 11:02:52.183 | 175 | 登录后首次完成配置刷新 |
| 11:02:59.732 | 212 | 第二步弹出 Bash 工具确认 |
| 11:03:14.915 | 214 | 收到终止信号 |

`worker.log` 为 0 字节，`session/` 为空，`outcome.json` 的 `sessionFile` 和 `resumeId` 均为 `null`，失败原因为「Antigravity 启动后 30 秒内未收到客户端事件，请检查 agy 登录状态和启动日志」。补审 `r-ceea86cb9e2d` 强制新建会话，`cli-20261212_110516.log` 也记录了同样的顺序。11:05:26.511 转发用户消息（L157），11:05:30.164 首次完成登录后的配置刷新（L179），11:05:38.909 弹出 Bash 确认（L212），11:05:46.873 收到终止信号（L214）。`outcome.json` 的失败、`sessionFile` 和 `resumeId` 与上次相同。两次都没有使用 `--conversation`，可以确认 1.5.29 新建窗格仍能出现先转发、后刷新、没有回调的时序，不能推断续聊的发生率。
