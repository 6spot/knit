# M3 审查中断后等待人工输入的时间线

记录来自 InvisKey 的 M3 commit shadow buffer 与 Shift+Backspace 事后回溯（k-b3d573bc5eb8）。受影响的是 Antigravity 窗格审查 `r-8f28ac2cb6f0`，原生对话前缀为 `440056b8`。以下为 2026-12-09 的 UTC+8 时间。摘录移除了用户路径、提示词、完整会话 ID 和请求参数。

## 同一次执行的三类证据

| 时间 | 来源 | 观测结果 |
| --- | --- | --- |
| 20:26:38 | `record.json` 的 `startedAt` | 本次审查开始 |
| 20:29:53 | `transcript_full.jsonl` 第 49、50 行 | 步骤 48、49 的 `created_at`，类型均为 `GENERIC`，步骤 49 内容标注 20:29:59 完成 |
| 20:30:02 | `cli-20261209_202639.log` 第 355、356 行 | 执行器收到 HTTP 400，连续记录两次相同的服务错误 |
| 20:30:39 | 同一 CLI 日志第 358 行 | 另有后台 `fetch_config` 的 403 警告，日志仍有写入 |
| 21:05:54 | 同一 CLI 日志第 604、605 行，转录第 52 行 | 客户端接收「继续」，转录中出现 `USER_INPUT`，步骤 52 |
| 21:05:55 | 转录第 53 行 | 步骤 53 生成 `PLANNER_RESPONSE`，正文以 `KNIT_AGY_SUBMIT` 开头 |
| 21:06:51 | `record.json` 的 `endedAt` 与 `outcome.json` | `verdict` 为 `changes_requested`，`failure` 为空，返回审查意见 |

CLI 关键行如下，仅保留辨识事件所需的部分。

~~~text
L355 20:30:02.079873 agent executor error: generating and executing: transport error (InvalidArgument, HTTP 400): User location is not supported for the API use.: FAILED_PRECONDITION
L356 20:30:02.081042 generating and executing: transport error (InvalidArgument, HTTP 400): User location is not supported for the API use.: FAILED_PRECONDITION
L358 20:30:39.605187 AICode request for fetch_config failed (failed to make AI Code FetchConfig request: PERMISSION_DENIED (code 403)
L604 21:05:54.989639 HandleUserInput called with text: "继续"
L605 21:05:54.990576 Forwarding user message to conversation 440056b8…
~~~

从执行器报错到客户端接收「继续」相隔约 35 分 52 秒。该执行的 `worker.log` 没有 HTTP 400，原生转录也未出现 HTTP 400 或地区错误正文。是否有其他可供运行中 Knit 消费的结构化错误事件尚未核实。不能假定主会话当时已经能直接读取这条错误，也不能据此断定重试必定有效。

## 静默时长的样本

取 M3 中有最终会话路径的 35 次执行，把执行开始、结束和时间落在区间内的原生事件 `timestamp` 或 `created_at` 转成同一时区，按时间排序后求各次最大相邻间隔。没有最终路径的执行不纳入。该统计反映最终转录的事件间隔，无法覆盖各次尝试的全部活动，也没有测量事件写盘延迟。

| 执行 | 客户端 | 最大间隔（秒） |
| --- | --- | ---: |
| `r-8f28ac2cb6f0` | Antigravity | 2161.0 |
| `r-fd2484458b08` | Pi | 318.8 |
| `r-28c78bc53f5e` | Pi | 316.5 |
| `r-d9b796f9c40a` | Pi | 135.0 |

2161 秒从最后一个 `created_at` 为 20:29:53 的工具事件算到下一次输入，和从 HTTP 400 开始计算的时长口径不同。样本中另有两次间隔超过 5 分钟。可用 10 分钟作为首次静默提醒的候选阈值，观察误报情况。持续时间本身不能证明执行失败。

## 为什么主会话一直等待

`src/adapters/pi/bridge-monitor.ts` 的 `notifyWhenEnded()` 为派发批次启动一次 `knit run wait`，等待返回后才收尾并发出 `knit.run-ended`。运行期间 `refreshStatus()` 刷新界面上的环节与时长，未依据模型、工具进展或服务错误触发中途唤醒。CLI 记录了 HTTP 400，但进程仍在运行，现有结束通知当时没有触发条件。

## 对提醒的约束

本次在人工输入后仍然交回了有效报告。即使收到可归属的服务错误，也应保留原等待、审查和结算流程。需要覆盖错误不可见、配置警告持续刷屏、重复错误、人工恢复和正常结束的顺序。只有能与本次尝试对应的证据，才可用于说明具体错误原因。

## 2026-12-12 补充复核

- 已复核原日志 `cli-20261209_202639.log` 第 355–358 行与第 604–605 行，以及 `InvisKey/.knit/.runtime/runs/r-8f28ac2cb6f0/worker.log`（仅含「会话模式：已自动回退新会话（需求摘要已变更）」），确认上述时间线与证据边界完全属实。
- 实测本机 `agy 1.5.29` 在 macOS `sandbox-exec` 下支持 `--log-file <temp>/cli.log` 写入单次尝试专属日志（未调用真实模型）；但该日志属 CLI 内部格式，若未启用专属 `--log-file`，Antigravity 窗格的服务报错仅能靠静默提醒覆盖。
- 对长耗时工具的区分能力：`AgyBroker` 可观测由 Knit 转发的 `run_command` 活跃子进程，但对 Pi 或无 broker 的工具调用，仅从外部转录无法可靠区分“长耗时命令正常运行”与“工具/确认已卡死”。
