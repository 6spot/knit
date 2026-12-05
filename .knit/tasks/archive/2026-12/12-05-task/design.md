# Knit 第一、二档能力升级总设计

本文档作为主任务 `Knit 第一、二档能力升级（k-575ddb4a57bd）` 的共享设计锚点。由于 Knit 仍处于新项目阶段、无须背负老项目兼容包袱，以下各项均按第一性原理直接收敛到终态结构，不保留旧 schema 过渡垫片。

## 1. 原子环节与工种工作流（子任务 1）

### 1.1 `.knit/workflow.yaml` 终态结构

删掉顶层单列表 `stages: [...]` 写法，改为「顶层 `stages` 原子环节字典 + `workflows` 工种编排映射」一份统一 schema：

```yaml
version: 1
defaultWorkflow: feature
model: provider/模型
thinking: high
maxRepairRounds: 5

stages:
  investigate:
    name: 调研
    prompt: .knit/agents/investigate.md
    tools: [read, exec, external]
  repro:
    name: 复现
    prompt: .knit/agents/repro.md
    tools: [read, write, exec, external]
    report:
      verdict: [reproduced, not_reproduced, blocked]
    onVerdict:
      not_reproduced: deliver
      blocked: repro
  implement:
    name: 实现
    prompt: .knit/agents/implement.md
    resume: true
    tools: [read, write, exec, external, network]
  review:
    name: 审查
    prompt: .knit/agents/review.md
    resume: true
    tools: [read, write, exec, external, network]
    report:
      verdict: [pass, changes_requested, blocked]
    onVerdict:
      changes_requested: implement
      blocked: review

workflows:
  feature:
    name: 功能开发
    stages: [implement, review]
  bugfix:
    name: 缺陷修复
    stages: [repro, implement, review]
  refactor:
    name: 结构重构
    stages: [implement, review]
  investigate:
    name: 只读调研
    worktree: false
    stages: [investigate]
```

关键约束：
- `stages` 为非空映射，键为阶段 ID（遵守既有 `WORKFLOW_STAGE_ID_PATTERN` 且不得为内置锚点 `discuss`/`deliver`）。每个原子环节定义一次模型、思考等级、角色文件、工具权限、并行 `executors`、`report`、`onVerdict` 和 `maxVisits`，供多个工种复用。
- `workflows` 为非空映射，键为工种 ID（同标识符规则，不得为内置锚点）。每个工种声明可选 `name`、`description`、可选 `worktree: boolean`（缺省沿用 `.knit/config.json` 的 `worktree.enabled`）以及非空且无重复的 `stages` 阶段 ID 列表（引用的 ID 必须存在于顶层 `stages`）。
- `defaultWorkflow` 必填（或当 `workflows` 仅有一项时可省，模板显式写出 `defaultWorkflow: feature`），值必须存在于 `workflows`。
- 校验规则按工种各自检查：每个工种内 `onVerdict` 目标必须属于该工种的 `stages` 或 `deliver`；每个工种独立检查回退环与 `maxVisits` 上限；`knit workflow validate --env` 校验全部被引用的原子环节的角色文件、模型和客户端环境。
- **区分独立审查门禁与非审查 verdict 环节**：现有 `progress.ts` 仅以 `Object.hasOwn(stage.report, "verdict")` 判定环节是否为独立审查环节，这会导致 `verification: self` 的 `bugfix` 任务误跳过 `repro`。新契约明确区分：只有声明了 `pass` 结论（或显式标记为审查门禁，如 `report.verdict` 包含 `"pass"`，或在环节定义中清晰表达）的环节才受 `verification === "independent"` 门控；`repro` 的 `verdict: [reproduced, not_reproduced, blocked]` 在 `bugfix` 工种下无论 `self` 还是 `independent` 均执行。

### 1.2 任务 frontmatter 与默认模板

- `task.md` 的 frontmatter 新增 `workflow` 字段（标识符格式），`knit task new` 新增 `--workflow <名称>`（省略时取当前项目 `workflow.yaml` 的 `defaultWorkflow`，无流程文件时回退 `feature`）。
- 首次派发决定 Worktree 模式时，优先级为：`workflow.worktree`（若显式声明） > `.knit/config.json` 的 `worktree.enabled`（缺省 `true`），并固定写入 `record.json.worktreeEnabled`。
- 新增两份角色模板：`assets/templates/agents/repro.md`（先复现、写失败用例或取证、不提前修改业务实现，复现不了直接报 `not_reproduced`）与 `assets/templates/agents/investigate.md`（只读查证代码与历史、引用 `文件:行号` 与实测命令输出、不改代码）。
- `assets/templates/workflow.yaml` 与本仓库 `.knit/workflow.yaml` 同步升级到新结构；`docs/design/DESIGN.md` 第 3、6、7、9、10 节同步更新。

## 2. 默认连续推进与 `--step` 单步模式（子任务 2）

### 2.1 行为与停机边界

- `knit run start <id>` **默认连续推进**任务所属工种的整条工作流（Pi 工具 `knit_run` 同步支持 `step: true`），不再在每个环节结束后都停下来等待人工手动再派下一个环节。
- 显式传入 `--step`（或 `step: true`）时，仅运行当前下一个环节并在结束后立即停止（保留精细调试与中途人工审阅能力）。
- **连续推进的停机条件**（命中任一条立即停止并唤醒主会话，绝不空转）：
  1. `nextStep` 为 `close`（全部必需环节走完，或 `onVerdict` 跳转到 `deliver`，如 `review pass`、`repro not_reproduced`）；
  2. `nextStep` 为 `arbitrate`（并行批次存在分歧、非 `pass` 或成员失败，须主会话裁决）；
  3. `nextStep` 为 `limit`（达到返工/进入次数上限）；
  4. 刚结束的单执行器环节失败（`failure !== null`）或返回 `blocked`（缺环境/需人决断）；
  5. 收到 `knit run cancel <id>` 取消信号。
- **自动续派情形**：单执行器环节正常结束且 `nextStep` 为新的 `stage`（例如 `repro(reproduced) → implement`、`implement → review`、或单执行器 `review(changes_requested) → implement` 且未达上限），由同一任务级后台推进进程自动启动下一环节，复用现有 `startRun` / `waitRun` 链路，不引入常驻守护进程，停机后立即退出。

### 2.2 取消、等待与唤醒体验

- 连续推进状态记录在运行目录（`.knit/.runtime/`），`knit run wait <id>` 默认等待整次连续推进停机（`--step` 时仅等当前批次）；`knit run status <id>` 与 Pi 底部/上方运行条实时反映当前所处环节与累计环节数。
- `knit run cancel <id>` 原子终止后续推进并按既有逻辑取消当前在跑的执行者。
- 推进结束后，唤醒通知汇总本轮自动推进经过的环节链（如 `repro(reproduced) → implement → review(pass)`）与最终停机原因、下一步建议和最新报告路径。

## 3. 审查 `Attention` 焦点与防削弱门禁提醒（子任务 3）

### 3.1 审查报告 `Attention` 焦点

- 更新 `assets/templates/agents/review.md`（并同步本仓库 `.knit/agents/review.md`）：要求审查报告末尾增加 `Attention` 小节，列出 1–3 条最需主会话/人类留意的风险点、边界取舍或未覆盖范围（确无风险写“无”）。
- 唤醒通知与主会话收尾时可直接摘出 `Attention` 项，降低人类验收通读成本。

### 3.2 防削弱门禁只读提醒

- 新增纯函数静态 diff 扫描模块（基于待审/待提交的真实 diff 新增行），识别疑似削弱检查与门禁的模式，例如：
  - 跳过或禁用测试（`.skip(`、`test.skip`、`describe.skip`、`it.skip`、`xit(`、`xdescribe(`、`@Disabled`、`@Ignore`、`pytest.mark.skip` 等）；
  - 屏蔽类型或静态检查（`@ts-ignore`、`@ts-expect-error`、`@ts-nocheck`、`eslint-disable`、`nolint`、`# noqa`、`# type: ignore` 等）。
- **只提示不机械阻断**（遵循 Knit“清晰事实提示优先于容易误拦的机械硬限制”原则）：
  - 在审查交接的 `<worktree-changes>` 中列出命中项（文件、行号与命中模式），提醒审查者重点核查是否为合理跳过；
  - 在 `knit deliver --preview` 中单独列为“疑似削弱门禁的改动”提示块（最多列出前 10 条，超出标总数），供用户在授权交付前一眼审视。

## 4. Agent 友好 CLI 细节补齐（子任务 4）

### 4.1 只读查询统一 `--json`

为以下只读命令增加 `--json` 选项，输出稳定、可解析的单一 JSON 对象（失败仍走 stderr + 非零退出码）：
- `knit task list [--archive] [--grep ...] [--limit ...] --json`
- `knit task show <id> --json`
- `knit run status <id> --json`
- `knit standards list --json`

### 4.2 `knit task cancel --preview`

- 与 `knit deliver --preview` 对称：`knit task cancel <id> --preview` 保持完全只读，不修改任务状态、不归档、不删 Worktree。
- 预览输出：目标归档路径、是否会强制删除独立 Worktree 与任务分支、以及该 Worktree 当前未提交改动统计（暂存、未暂存、删除、未跟踪文件数，并列出前 10 个待丢弃路径提示），让用户和 Agent 在不可逆丢弃前先看清影响面。

## 5. 仓库内规范与流程盲测消融脚手架（子任务 5）

- 位置：`scripts/eval/`（不列入 `package.json` 的 `files`，不进入 npm 发布包，零增加 Knit 用户复杂度）。
- 结构：
  - 2–3 个小而真实的隔离夹具任务（例如：边界缺陷修复、含冗余分支与重复校验的重构、带边界约束的新增功能），每个任务配备**确定性自动探针测试**与客观指标采集（通过率、返工数、diff 增删行数、冗余模式计数、token/耗时）；
  - 严格防污染盲测隔离：候选运行在干净临时目录，提示词与目录名不出现 `eval`/`test`/`judge`/`rubric`/`candidate` 字样，仅通过受控规范目录切换对照组（例如：完整内置规范 vs 去掉 `engineering.md` vs 零内置规范）；
  - 支持 `--dry-run` / 模拟执行器模式，确保脚手架自身可离线通过自动化测试验证；
  - **边界**：本子任务只交付脚手架与离线验证，**不调用真实模型**；实际花真实模型跑第一轮消融实验单独授权另起任务。
