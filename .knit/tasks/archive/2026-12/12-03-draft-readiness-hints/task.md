---
id: k-ae4290d5c5ac
title: 区分 draft 任务的待完善与待确认状态提示
status: delivered
stage: null
verification: self
parent: null
dependsOn:
  - k-ed779d423306
priority: P2
createdAt: 2026-12-03T12:36:29.415Z
---

## 目标与范围

消除「草稿已写全、只差用户点头确认」与「草稿尚在讨论、还有缺项或阻塞」混用同一套 `draft`／「先确认需求」提示带来的误解，让用户和新会话里的 Agent 一眼看清 `draft` 任务的实际齐备程度。

已定方案：

1. **不新增任务状态，只做只读事实提示分流**
   - 保持 `TASK_STATUSES`（`draft`/`ready`/`active`/`done`/`delivered`/`cancelled`）、`task.md` frontmatter 字段、`currentStatus`、`nextStep` 与 `readyTask` 的校验放行规则不变，不增加新的硬阻断。
   - 在 `src/domain/task-requirements.ts` 中提供一个纯函数，基于 `task.md` 需求部分与 `verification` 判断 `draft` 是否已具备确认条件：
     - **待完善**：满足任一项即视为待完善——`## 目标与范围` 为空、`## 完成条件` 为空、`clarifyStateOf` 中 `blocking > 0`、`scenarioStateOf` 存在结构错误（`issues.length > 0`），或 `verification === "independent"` 且合法场景数为 `0`。
     - **待确认**：以上均满足，即正文齐备、无阻塞项、满足确认条件（同时保留 `assumed` 数量与合法场景数供提示使用）。

2. **三处输出按事实分流展示**
   - **`knit task list`（`src/cli/task.ts`）**：活跃列表中的 `draft` 任务标出齐备状态——待完善显示 `draft（待完善）`，已齐备显示 `draft（待确认）`；若同时属于确认后改过需求（`stale`），保留「确认后改过需求」提示（如 `draft（待完善，确认后改过需求）` / `draft（待确认，确认后改过需求）`）。归档列表不变。
   - **`knit task show`（`src/cli/task.ts`）**：`draft` 任务的状态行同样区分 `draft（待完善）` 与 `draft（待确认）`（以及 `stale` 提示），并在待完善时简要指明原因（如缺少目标与范围、缺少完成条件、存在阻塞项或场景写法问题）。
   - **主会话上下文与状态提示（`src/application/session-context.ts`）**：`statusLines` / `nextActions` 对 `draft` 状态按齐备情况分流——
     - 待完善时：提示先补齐具体缺项（缺少目标与范围／缺少完成条件／还有 N 项 `[blocking]`／场景写法有问题／独立审查缺少场景），完成后再运行 `knit task ready <id>`（Pi 工具模式用 `knit_task action=ready taskId=<id>`）；
     - 已齐备时：提示「需求已齐备，待用户确认（确认后运行 `knit task ready <id>` / `knit_task action=ready taskId=<id>`）」，若存在 `[assumed]` 顺带注明含 N 项未确认假设。

3. **内置讨论规范补齐汇报引导（`assets/standards/discussion.md`）**
   - 在「确认」一节补充：向用户介绍或跨会话接手已有 `draft` 任务时，先按实际齐备状态明确说明它是「尚有缺项或待澄清，需要继续讨论」，还是「内容已齐备、无阻塞项，只待用户确认」；若已齐备，直接给出关键决定与完成条件的简明摘要请用户确认，避免笼统复述成“草稿范围和完成条件尚未确认”。
   - 若 `docs/design/DESIGN.md` 中对 `draft` 状态展示或 `knit task list`/`show`/上下文提示有对应说明，同步更新保持一致。

范围外：
- 不改动 `readyTask` 对空区段的拒绝规则（保持原有只拦截 `blocking`、场景结构错误和 `independent` 缺场景的边界，避免误拦）；
- 不新增中间状态，不改 `record.json` 结构；
- 全局安装（`npm run pack:install`）不在本次范围内，交付后另定。

依赖说明：因与 `支持并引导使用按需引用的领域规范（k-ed779d423306）` 均会修改 `assets/standards/discussion.md`，通过 `dependsOn` 排在其交付合并之后实施。

## 完成条件

### Requirement: 实时区分 `draft` 任务的待完善与待确认状态

#### Scenario: 空壳草稿、有阻塞项或场景有误的 `draft` 展示为待完善

- GIVEN 存在 `draft` 任务，分别出现 `## 目标与范围` 为空、`## 完成条件` 为空、`## 待澄清` 含 `- [blocking]`、场景结构错误，或 `verification: independent` 且场景数为 `0`
- WHEN 分别运行 `knit task list`、`knit task show <id>` 和 `knit context <id>`
- THEN `knit task list` 显示 `draft（待完善）`
- AND `knit task show <id>` 与 `knit context <id>` 明确提示待完善及对应缺项，而非笼统只写「先确认需求」
- AND `knit task ready <id>` 的原有校验与放行行为保持不变

#### Scenario: 正文齐备且无阻塞项的 `draft` 展示为待确认

- GIVEN 存在 `draft` 任务，其 `## 目标与范围` 与 `## 完成条件` 非空、`blocking` 为 `0`、无场景结构错误（且 `independent` 时至少有 1 个合法场景）
- WHEN 分别运行 `knit task list`、`knit task show <id>` 和 `knit context <id>`
- THEN `knit task list` 显示 `draft（待确认）`
- AND `knit task show <id>` 与 `knit context <id>` 明确提示需求已齐备、待用户确认（含 `[assumed]` 时标出未确认假设数），并给出确认命令
- AND 确认后改过需求回退为 `draft` 的任务仍保留「确认后改过需求」提示

### Requirement: 内置讨论规范与测试覆盖同步更新

#### Scenario: 规范引导与自动化测试通过

- GIVEN 已按方案更新 `assets/standards/discussion.md`（及涉及的 `docs/design/DESIGN.md`）与受影响测试
- WHEN 运行 `npm run typecheck`、`npm run build` 及受影响测试（含任务解析、CLI、上下文测试）
- THEN 全部类型检查、构建与测试通过，0 失败

## 待澄清

## 相关资料

- `src/domain/task-requirements.ts` — 核对 `clarifyStateOf` 与 `scenarioStateOf`，在此补充 `draft` 齐备判断纯函数
- `src/application/task-lifecycle.ts` — 核对 `readyTask` 现有校验条件，确保只读提示分流与现有校验口径一致且不新增硬阻断
- `src/application/session-context.ts` — 核对 `statusLines` 与 `nextActions` 中 `draft` 状态的提示生成
- `src/cli/task.ts` — 核对 `taskListLines` 与 `task show` 中 `draft` 状态的展示逻辑
- `src/cli/shared.ts` — 核对 `shownStatus` 对 `stale` 状态的计算方式
- `assets/standards/discussion.md` — 在「确认」一节补充接手或汇报已有 `draft` 任务时的明确区分引导
- `docs/design/DESIGN.md#32-状态` — 核对 `draft` 状态说明是否需要同步补充展示口径

## 结果

已核对 3 个验收场景。task list、task show 和会话上下文共用只读判断，分别展示 draft（待完善）与 draft（待确认）；详情和上下文给出缺项或确认指令，并提示未确认假设和确认后改动。临时项目逐项验证了五类待完善草稿和含假设的齐备草稿，ready 的放行与拒绝行为符合原有规则。讨论规范和设计说明已同步。类型检查、构建、git diff --check 通过；全量测试 714 项，704 通过、10 项因环境跳过、0 失败。
