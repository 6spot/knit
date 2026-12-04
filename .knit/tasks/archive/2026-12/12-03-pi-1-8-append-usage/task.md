---
id: k-92969a32ec66
title: Pi 主会话接入 pi.appendUsage() 汇总执行者用量
status: delivered
stage: null
verification: independent
parent: k-2a89818c91ec
dependsOn:
  - k-f29d6d49e548
  - k-17b0ec9bcd52
priority: P2
createdAt: 2026-12-03T13:02:26.638Z
---

## 目标与范围

Pi 1.8.0 新增扩展 API `pi.appendUsage(record)`，用于将独立会话（如子 Agent / 后台执行者）产生的模型用量与费用计入当前 Pi 主会话的会话统计、`/session` 按模型拆分与底部状态栏费用，且不进入模型上下文。

本任务在 Knit 的执行结算与 Pi 主会话桥接中接入该能力，使 Pi 主会话派发 Knit 执行者并在批次结束收到唤醒通知时，自动将本次批次各执行者产生的模型用量记入主会话：

1. **用量采集与增量口径**：
   - 在执行者运行结束结算或等待命令读取结果时，提取本次 run 实际新增的模型用量。原生续聊（`resume: true`）只计本轮增量。
   - 已确认统计 Pi 和 Antigravity 两种执行者。同一 run 内，按实际 `provider` 和 `model` 汇总，使会话统计保留模型归属。
     - **Pi 执行者**读取原生 JSONL 中本次新增的助手消息、`compaction`、`branch_summary`、`usage` 条目和带用量的工具结果。保留真实 token 明细和费用，模型归属与 Pi 1.8.0 自身统计一致，工具和摘要使用 Pi 的 `Tools/summaries` 分组。
     - **Antigravity 执行者**读取本次后台 `agy.jsonl` 的 `result.usage` 或窗格原生转录中的本轮统计。映射 `input_tokens`、`output_tokens`、`thinking_tokens`、`cache_read_tokens` 和 `total_tokens` 等可用字段，按实际口径拆分缓存和思考 token，避免重复加总。`provider` 为 `"antigravity"`，`model` 使用真实模型名，缺失时用 `"default"`。费用各字段填 `0`，表示缺少美元计价数据。
   - 无法解析或缺失用量数据时（如启动即失败、日志文件缺失），静默忽略该条用量，不得影响正常结算、唤醒通知或主会话流程。
2. **Pi 主会话桥接记账与幂等**：
   - `src/adapters/pi/bridge.ts` 在 `pi.appendUsage` 方法存在时调用它写入主会话（Pi < 1.8.0 无该方法时安全跳过，保持兼容）。
   - `kind` 使用固定语义标识（如 `"knit"`），`note` 标明可读来源（如任务 ID、环节与执行 ID）。
   - 确保同一次唤醒通知重发/恢复（`recover`）或取消时不会重复调用 `pi.appendUsage()` 造成重复计费。
3. **跨层契约与文档**：
   - 视实现方案需要更新 `record.json` / 执行目录数据契约或 `knit run wait` 的结构化输出，保持现有 `knit run wait`（无 `--pi-notice`）和 `[KNIT WAKE]` 通知卡片正文格式不被破坏。
   - 同步更新 `docs/design/DESIGN.md` 对应章节说明。

涉及模块：`src/adapters/pi/bridge.ts`、`src/application/`（执行结算或 `run-control` / `session-context`）、`src/cli/run.ts`、必要时的 `src/contracts/`、相关测试（`test/bridge-run.test.mjs`、`test/bridge.test.mjs`、`test/run-execute.test.mjs` 等）及 `docs/design/DESIGN.md`。

范围外：
- 不在模型上下文中注入费用或 token 文本。
- 不向非 Pi 宿主（Antigravity、WorkBuddy、Qoder）扩展计费接口。
- 不修改现有 `[KNIT WAKE]` 通知卡的标题与正文结构。

## 完成条件

### Requirement: 将本次执行批次的实际模型用量计入 Pi 主会话

#### Scenario: 单个 Pi 执行者产生用量

- GIVEN Pi 1.8.0 主会话已派发一个 Pi 执行者，执行日志包含本次新增的费用和 token 数据
- WHEN 批次结束，桥接将用量写入发起派发的主会话
- THEN 每个有用量的模型分组收到一条有效的 `pi.appendUsage()` 记录，token 及美元费用之和与该段原生记录相符，保留实际模型或 Pi 的工具和摘要分组
- AND `kind` 标识来源，`note` 可定位任务、环节和运行，费用和 token 仅进入 Pi 统计

#### Scenario: 混合批次归集 Antigravity 后台与窗格的用量

- GIVEN 同批次有多个执行者，其中包含 Pi 与 Antigravity，AGY 后台和窗格分别有本轮可读的源记录
- WHEN 各成员结束并唤醒发起会话
- THEN Pi 与 AGY 各自按本次运行和模型记账。AGY 使用 `antigravity` 及实际模型名，缺少模型名时为 `default`，token 反映本轮有效记录，费用各项为 `0`
- AND 同一成员的思考或缓存 token 在主会话总量中只计算一次

#### Scenario: 原生续聊保留前一轮历史

- GIVEN 上一轮用量已经记账，新一轮原生续聊的日志中仍能读到旧记录
- WHEN 本轮结束并生成用量记录
- THEN 只累计本轮新产生的用量。以可复用的原生会话为样本覆盖 Pi 和 Antigravity，前一轮的 token 和费用各只出现一次

#### Scenario: 通知恢复、重发或取消

- GIVEN 同一批次的一部分或全部用量已经写入 Pi 主会话
- WHEN 压缩或中断后 `recover` 重发通知，或再次处理同批取消和结算
- THEN 每个已有的运行及模型分组保持一次记账，后续有效成员仍按正常流程处理，原有唤醒和取消行为可观察

#### Scenario: 旧 Pi 宿主或缺少有效用量

- GIVEN 宿主没有 `appendUsage`，或执行者在启动时失败、用量文件缺失、部分记录无法解析
- WHEN 批次结算并完成原有通知流程
- THEN 现有 `knit run wait` 输出和 `[KNIT WAKE]` 卡片标题、正文及通知语义正常，有效用量在支持记账的宿主上仍可入账

用真实形状的本地夹具覆盖各场景，以少量完整派发验证接线。运行 `npm run typecheck`、`npm run build`、受影响测试和全量 `npm test`，由未参与实现的执行者独立审查。

## 待澄清

无。

## 相关资料

- `src/adapters/pi/bridge.ts` — 核对 `Pi` 接口声明、`notifyWhenEnded` 唤醒流程与 `recover` 重试逻辑。
- `src/cli/run.ts` 与 `src/application/session-context.ts` — 核对 `knit run wait --pi-notice` 的输出通道。
- `src/application/run-finish.ts` 与 `src/contracts/task.ts` — 核对执行记录结算落盘与字段契约。
- `src/adapters/pi/native-file.ts` 与 `src/adapters/antigravity/execution.ts` — 核对 Pi 原生 JSONL 与 AGY `agy.jsonl` 的记录结构。
- `docs/design/DESIGN.md` — 核对第 9 节 Pi 桥接与通知卡设计。
- `.knit/tasks/12-03-pi-1-8-append-usage/research/usage-records.md` — Pi 1.8.0 扩展接口、其自身的模型分组和 AGY 1.5.22 窗格原生计数字段。

## 结果

Pi 主会话通过 `pi.appendUsage()` 计入发起会话所派发的 Pi 和 Antigravity 执行者本轮增量，保留模型归属，按运行与模型去重。Pi 保留 token 与费用，Antigravity 保留 token、费用记 0。

实现执行 `r-4a21d31e0ceb` 两次传入带 `:unused`、`:unused2` 后缀的文件路径，编辑工具返回 `ENOENT`，该执行结束时改动数为 0。主会话核对工作树后，在同一任务工作树上以 `0abd501` 为基线完成实现。独立审查覆盖 13 个已跟踪文件和新文件 `src/application/run-usage.ts`。

结算在执行记录上按模型保存本轮用量。Pi 发起会话在批次完成或整批取消后登记属于该次派发的已结算成员。单次及并行派发、Pi 与 AGY 后台和窗格续聊、部分成员已入账、通知重发及取消均有自动化覆盖。AGY 的连续两轮回执和单步输入、缓存、思考 token 的数值出处见上述研究摘录。

| 主会话验证 | 实际结果 |
| --- | --- |
| `npm run typecheck`、`npm run build`、`git diff --check`，以及新增源码的行末检查 | 通过 |
| `node --test test/antigravity.test.mjs test/run-execute.test.mjs test/bridge-run.test.mjs test/bridge.test.mjs` | 161 项，158 通过、3 跳过、0 失败，21.02 秒。macOS 沙箱下 AGY 后台与窗格返工场景均通过。 |
| `npm test` | 726 项，716 通过、10 跳过、0 失败，测试耗时 46.89 秒。 |
| Pi 1.8.0 `SessionManager.inMemory`、`getUsageCostBreakdown` 与桥接记账函数 | 同一混合批次处理两次，保存 2 条 `usage`。Pi 分组 128 token、0.06 美元，AGY 分组 30,496 token、费用字段为 0。模型上下文消息数为 0。 |

主检出 `.knit/.runtime/runs/r-4a21d31e0ceb/` 中的 `main-targeted.log`、`main-full.log`、`main-pi-usage.log` 为上述三项的原始输出。本轮使用本地夹具和 Pi 原生会话接口，真实模型验证安排在第 8 项。

独立审查 `r-156ce208dfc7` 核对全部 14 个文件和 5 个验收场景，结论为 `pass`。审查者复跑调度与 Pi 桥接测试 75 项，72 通过、3 跳过、0 失败，并验证了多模型、续聊起点、部分取消和旧宿主等边界。在审查者的 macOS 嵌套沙箱内，另跑的 565 项测试有 17 项因系统权限受限失败，Antigravity 沙箱端到端测试也受 `sandbox_apply: Operation not permitted` 等限制。审查者对这些场景核对了同一工作树的主会话原始日志和统计。
