# Pi 1.8.0 与 Antigravity CLI 1.5.22 的用量记录

## Pi 扩展接口

Pi 1.8.0 随包的 `docs/extensions.md` 的 `pi.appendUsage(record)` 一节说明，独立执行者的用量可以写入主会话。费用进入底栏，用量进入会话统计和 `/session` 按模型的拆分。条目保存在会话 JSONL 中，并从对话视图和模型上下文中省略。`dist/core/extensions/types.d.ts` 将 `UsageRecord` 定义为 `UsageEntry` 的 `kind`、`provider`、`model`、`usage` 和可选 `note` 字段。

`usage` 有 `input`、`output`、`cacheRead`、`cacheWrite` 和 `totalTokens`。`usage.cost` 有相应四项及 `total`。`dist/core/usage-totals.js` 中的 `addUsageToTotals` 分别累加这四项及 `cost.total`，`getUsageCostBreakdown` 将前四项相加得到各分组显示的 token 数。映射其他客户端的字段时，缓存和思考 token 在这个和里各只计算一次。

## Pi 原生 JSONL

核对 Pi 1.8.0 的 `docs/session-format.md`、`dist/core/session-manager.d.ts` 及 `dist/core/usage-totals.js` 中的 `getUsageCostBreakdown`，可以直接对照 Pi 自己报告的分组。

| 原生条目 | 用量位置 | Pi 的模型分组 |
| --- | --- | --- |
| `message`，角色为 `assistant` | `message.usage` | `message.provider` 及 `message.responseModel ?? message.model` |
| `usage` | `entry.usage` | `entry.provider` 及 `entry.model` |
| `compaction` 或 `branch_summary` | 可选 `entry.usage` | `Tools/summaries` |
| `message`，角色为 `toolResult` | 可选 `message.usage` | `Tools/summaries` |

`compaction.tokensBefore` 是压缩前的上下文长度。该条目中生成摘要实际使用的 token 和费用在 `usage`。保留原生续聊前的历史条目时，同一条历史用量也会保留在文件里。

## Antigravity 后台回执与原生转录

Knit 在每次后台运行的 `session/agy.jsonl` 中保存 AGY 的 `stream-json` 事件。AGY 的连续两轮样本中，首个 `result.usage` 报告 `input_tokens: 30384`、`output_tokens: 4`、`cache_read_tokens: 0`、`total_tokens: 30388`。第二轮的 `DONE` 步骤报告 `278`、`4`、`30214`、`282`，随后 `num_turns: 2` 的 `result.usage` 报告 `30662`、`8`、`30214`、`30670`。这些数值摘自实现运行 `r-4a21d31e0ceb` 原始会话第 113 行保留的 CLI 协议示例。`result` 在同一进程内累计，`DONE` 步骤提供单步计数。缓存是单列字段，AGY 的 `total_tokens` 在这个样本中等于输入加输出。另一条回执的 `output_tokens: 589` 中含 `thinking_tokens: 551`。Pi `/session` 汇总时，输入、输出、缓存各计一次，思考是输出的明细。

核对本仓库一次 AGY 1.5.22 窗格审查留下的原生 `transcript_full.jsonl`，其中 9 条带 token 统计的记录都为 `type: "PLANNER_RESPONSE"`，并在行的顶层含有 `step_index`、`model`、`input_tokens`、`output_tokens`、`cache_read_tokens`。这些行没有 `total_tokens` 或美元费用字段。这里摘录的是该版本一个转录的字段形状，适合构造测试样本。原始消息、工具参数和本机会话路径不属于测试输入。
