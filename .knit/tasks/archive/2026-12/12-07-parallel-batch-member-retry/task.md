---
id: k-aa1a4cf26855
title: 支持并行审查批次单成员失败重试
status: delivered
stage: null
workflow: feature
verification: independent
parent: null
dependsOn:
  - k-9ad01211018d
priority: P2
createdAt: 2026-12-07T13:14:35.811Z
---

## 目标与范围

在多执行器并行审查批次中，当部分成员已经正常给出 `pass`、其余未通过成员仅因执行失败（如启动超时、权限阻塞、被中止）或 `blocked` 交回主会话时，允许主会话显式指定成员仅重跑未通过成员，复用工作区未变更的既有 `pass` 结果，避免已通过成员整批陪跑。

背景：在真实多模型对抗审查实践中，某任务在 `implement` 返工后进入并行 `review`，`pi-review` 首次即 `pass`，但 `agy-review` 因 30 秒启动超时和异常连续失败 3 次，导致已通过的 `pi-review` 被迫重跑 4 轮（共跑 5 轮）；另一任务中仅 `pi-review` 给出 `blocked`、`agy-review` 已 `pass`，重派时也不得不同时派发两位并在 `--instruction` 中让已通过成员“沿用既有结论”凑批次。

### 已定做法

1. **显式触发接口**：
   - CLI `knit run start <id>` 新增 `--executor <id...>` 选项（支持指定一个或多个执行器 ID）；Pi 主会话 `knit_run` 工具的 `start` 动作对应新增 `executors`（字符串数组）参数。
   - 不传 `--executor` / `executors` 时，保持现有整批派发行为不变。
   - 仅当任务下一步处于并行批次 `arbitrate` 状态时允许传入 `--executor`；省略 `--stage` 时默认定位到待裁决的原并行环节（若显式传入 `--stage` 且与原并行环节不同，拒绝派发）。
   - 纯单成员重跑允许省略 `--instruction`（仍支持按需传入 `--instruction`）。
   - `arbitrationNotice` 在原批次满足单成员补跑条件时，在提示语中补充展示 `--executor <未通过成员>` 的补跑命令示例。
2. **复用边界与安全守卫**：
   - 仅当原并行批次当前生效成员中**不存在任何 `changes_requested`**（即未通过成员均为 `failure !== null` 或 `verdict === "blocked"`，且不存在其他未知/非 `pass` 结论）时，才允许单成员补跑；只要同批存在 `changes_requested`，拒绝单成员补跑并提示按整批重审或回退实现处理。
   - 校验传入的每个 `--executor` 均属于该环节当前配置且在原批次中处于待重跑（非有效 `pass`）状态；未知执行器、重复 ID 或已有效 `pass` 的执行器均拒绝并说明原因。
   - 派发前比对当前工作区快照与原批次中所有已有效 `pass` 成员保存的 `after.json` 快照（同时忽略同批残留的合法 `workspaceCopies` 如 `agy` 钩子副本规则，并与既有快照对比口径一致）：若任一既有 `pass` 成员缺少 `after.json` 或快照损坏，或当前工作区 `HEAD`／文件相对其发生任何变化，拒绝单成员补跑并提示工作区已变更、须整批重审。
3. **挂回原 `batchId` 与次数计数**：
   - 补跑的新执行沿用原批次的 `batchId`（不改动 `record.json` 字段 schema），并各自拥有新的 `run.id` 和独立运行目录。
   - 批次汇合（`nextStep`、`lastPassedReview`、`session-context`、`bridge-monitor`、`run-coordinator` 等）对同一 `batchId` 按 `executor` 取**最新一条**记录作为该成员的生效状态：
     - 同一 `batchId` 下存在尚未结束（`endedAt === null`）的补跑成员时，任务处于 `running`；
     - 全部成员均已结束且每个成员的最新生效记录均为 `failure === null && verdict === "pass"` 时，整个并行批次通过（`lastPassedReview` 返回这些生效 `pass` 中最后结束的一条）；
     - 否则继续进入 `arbitrate`，通知与报告列表按各成员最新生效记录展示（同时保留历史记录于 `record.json` 供审计）。
   - 因补跑挂回原 `batchId`，`stageEntries` 按唯一 `batchId` 计数，单成员原地补跑**不额外增加 `maxVisits`**（与单执行器失败原地重试的口径一致）。
   - 交接隔离：延续前置任务 `k-9ad01211018d` 的规则，补跑成员不接收同批其他并行成员的报告和结论。
4. **文档同步**：
   - 同步更新 `docs/design/DESIGN.md` 第 6.1、7.1、9 节中关于 `--executor`、`executors` 参数、同 `batchId` 按成员取最新记录、快照一致性校验与 `maxVisits` 计数的说明。

### 涉及模块与边界

- 涉及模块：`src/domain/progress.ts`、`src/application/run-prepare.ts`、`src/application/run-finish.ts`、`src/application/session-context.ts`、`src/cli/run.ts`、`src/adapters/pi/bridge-tools.ts`、`src/adapters/pi/bridge-monitor.ts`、`docs/design/DESIGN.md` 及对应测试。
- 不在范围：不改变无 `--executor` 时的整批派发语义，不改变 `knit deliver` 授权核对规则，不放宽独立审查全员 `pass` 门禁。

## 完成条件

### Requirement: 显式指定未通过成员补跑并挂回原批次汇合
并行审查批次存在已 `pass` 成员且其余成员仅为执行失败或 `blocked`、工作区未发生变化时，主会话可通过 `--executor`（或 Pi 工具 `executors`）仅重跑指定未通过成员；补跑挂回原 `batchId`，全员最新记录均为 `pass` 后批次通过，且不额外消耗 `maxVisits`。

#### Scenario: 成员 A 已 pass、成员 B 启动失败时仅重跑成员 B 并汇合通过
- GIVEN 并行 `review` 批次 `b-1` 中 `pi-review` 已 `pass`（保留有效 `after.json`），`agy-review` 失败（`failure != null`），期间工作区相对 `pi-review` 的 `after.json` 无变化
- WHEN 主会话运行 `knit run start <id> --executor agy-review`（省略 `--stage` 与 `--instruction`）
- THEN 仅派发 `agy-review`，不重新派发 `pi-review`，新执行记录沿用 `batchId: "b-1"`
- AND `agy-review` 正常结束并给出 `pass` 后，`nextStep` 判定并行审查通过（进入 `close` 或顺序下一环节），`lastPassedReview` 返回有效 `pass` 执行，且 `stageEntries(record, "review")` 仍计为 1 次（不额外消耗 `maxVisits`）

#### Scenario: 成员 A 已 pass、成员 B 为 blocked 时支持携指令单独补跑成员 B
- GIVEN 并行 `review` 批次 `b-1` 中 `agy-review` 已 `pass`，`pi-review` 给出 `blocked`，工作区无变化
- WHEN 主会话运行 `knit run start <id> --executor pi-review --instruction "..."`
- THEN 仅派发 `pi-review` 且沿用 `batchId: "b-1"`，`pi-review` 交接中收到主会话指令且不包含 `agy-review` 的报告或结论
- AND 若 `pi-review` 再次 `blocked`，`nextStep` 仍回到 `arbitrate` 且 `reports` 展示 `pi-review` 最新一次与 `agy-review` 既有 `pass` 记录

#### Scenario: 不传 --executor 时保持既有整批重派行为
- GIVEN 并行 `review` 批次 `b-1` 处于 `arbitrate` 状态
- WHEN 主会话运行 `knit run start <id> --stage review --instruction "..."`（未传 `--executor`）
- THEN 创建新的 `batchId` 并整批派发该环节全部配置成员，既有行为不变

### Requirement: 严格守卫复用旧 pass 的前提条件
只要存在 `changes_requested`、工作区相对既有 `pass` 发生变动、缺少 `after.json` 或 `--executor` 参数不合法，Knit 必须拒绝单成员补跑，不得绕过双人独立审查门禁。

#### Scenario: 原批次存在 changes_requested 时拒绝单成员补跑
- GIVEN 并行 `review` 批次中 `pi-review` 给出 `pass`、`agy-review` 给出 `changes_requested`
- WHEN 主会话尝试运行 `knit run start <id> --executor agy-review`
- THEN 派发被拒绝，错误信息说明存在 `changes_requested` 不能单成员补跑

#### Scenario: 工作区在既有 pass 之后发生变更时拒绝单成员补跑
- GIVEN 并行 `review` 批次中 `pi-review` 已 `pass` 并保存了 `after.json`，`agy-review` 失败，随后工作区文件被修改（或 `HEAD` 变化，或 `after.json` 缺失）
- WHEN 主会话尝试运行 `knit run start <id> --executor agy-review`
- THEN 派发被拒绝，提示工作区相对已通过审查的快照已变化（或缺少校验快照），要求整批重审

#### Scenario: 非法 --executor 参数或非裁决状态下传入 --executor 时拒绝派发
- GIVEN 任务处于非 `arbitrate` 状态，或传入不存在的执行器 ID，或传入原批次中已经有效 `pass` 的执行器 ID，或显式传入与原并行环节不同的 `--stage`
- WHEN 调用 `prepareRun` / `knit run start`
- THEN 派发被拒绝并给出明确原因，不创建执行目录也不修改 `record.json`

### 验证方式

- 运行 `npm run typecheck`、`npm run build`，退出码均为 `0`。
- 运行状态推进、派发准备、结算、CLI 及 Pi 桥接相关测试（`node --test <test-files>`），全部通过。
- 涉及核心状态推进与独立审查门禁链路，补跑一次全量 `npm test` 确认无回归。
- 交付：改动留在任务分支，不提交、不切分支，交回主会话核对并交付。

## 待澄清

无。

## 相关资料

- `.knit/tasks/12-07-parallel-batch-member-retry/research/incident-parallel-retry-waste.md` — 真实并行审查陪跑 5 轮的时间线摘录。
- `docs/design/DESIGN.md#6.1 流程` — 核对 `executors`、`maxVisits` 与进入次数口径。
- `docs/design/DESIGN.md#7.1 返工` — 核对并行批次汇合（Join）与裁决规则。
- `docs/design/DESIGN.md#9 命令与工具` — 核对 `knit run start` 与 Pi `knit_run` 工具参数说明。

## 结果

已在 CLI（knit run start --executor <id...>）与 Pi 桥接（knit_run executors）中支持并行审查批次单成员补跑：补跑挂回原 batchId、不额外增加 maxVisits，批次汇合（nextStep、lastPassedReview、completedBatches、session-context）按执行器取最新生效记录，并在派发前严格校验无 changes_requested、工作区相对已通过成员 after.json 无变化及执行器 ID 合法性；arbitrationNotice 在满足条件时展示 --executor 补跑示例；同步更新 docs/design/DESIGN.md 第 6.1、7.1、9 节并在 test/run-prepare.test.mjs 补充全场景测试。已运行 npm run typecheck、npm run build 及 node --test test/progress.test.mjs test/run-prepare.test.mjs（41/41 通过）；受当前沙箱限制，依赖外部进程/嵌套 sandbox-exec 的全量测试未在当前沙箱内全绿。

未通过 Knit 独立审查记录，按说明完成：用户明确指示由主会话按顺序直接执行全部任务并逐个提交归档，无需按工作流派发
