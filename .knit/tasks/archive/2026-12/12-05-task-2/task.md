---
id: k-e8211fe53b45
title: 工作流契约重构为原子 stages 与 workflows 工种编排
status: delivered
stage: null
verification: independent
parent: k-575ddb4a57bd
dependsOn: []
priority: P1
createdAt: 2026-12-05T02:14:16.400Z
---

## 目标与范围

将 Knit 的工作流契约从单一线性 `stages` 列表重构为「顶层 `stages` 原子环节字典 + `workflows` 工种编排映射」的终态结构，支持不同工种（默认模板预置 `feature`、`bugfix`、`refactor`、`investigate`）按需编排环节、覆盖 Worktree 模式并复用原子环节配置；不保留旧版单列表 `stages` 的兼容分支。

核心实现要求（详见主任务共享设计 `.knit/tasks/12-05-task/design.md#1-原子环节与工种工作流（子任务-1）`）：

1. **工作流配置契约与解析校验**（`src/contracts/workflow.ts`、`src/domain/workflow.ts`、`src/cli/project.ts`）：
   - 顶层 `stages` 改为非空映射（键为阶段 ID，遵守 `WORKFLOW_STAGE_ID_PATTERN` 且不得为内置锚点 `discuss`/`deliver`），各原子环节定义模型、思考等级、角色文件、工具权限、并行 `executors`、`report`、`onVerdict` 和 `maxVisits`。
   - 新增顶层 `workflows` 非空映射（键为工种 ID，同标识符规则、不得为内置锚点）与 `defaultWorkflow`（须存在于 `workflows`）。每个工种声明可选 `name`、`description`、可选 `worktree: boolean` 以及非空且无重复的 `stages` 阶段 ID 列表（引用的 ID 须存在于顶层 `stages`）。
   - 按工种独立校验 `onVerdict` 目标（须属于该工种的 `stages` 或 `deliver`）与回退环 `maxVisits` 上限，保留准确行号与稳定问题码。
   - `knit workflow show` 清晰列出各工种（标出默认工种与 `worktree` 覆盖）及其阶段链与原子环节配置；`knit workflow validate [--env]` 校验整个配置及全部被工种引用的原子环节。
   - `knit standards list` 的 `knownStages` 取内置锚点与所有原子 `stages` ID。
2. **任务 `workflow` 字段与状态推进**（`src/contracts/task.ts`、`src/domain/task.ts`、`src/domain/progress.ts`、`src/application/task-store.ts`、`src/application/run-prepare.ts`、`src/application/session-context.ts`、`src/cli/task.ts`、`src/adapters/pi/bridge.ts`）：
   - `task.md` frontmatter 新增可选 `workflow` 字段（标识符格式）；读取缺失 `workflow` 的旧任务或归档任务时回退到当前配置的 `defaultWorkflow`，不报错。
   - `knit task new` 与 Pi 工具 `knit_task(action="new")` 新增可选 `--workflow <名称>` / `workflow` 参数；省略时写入项目 `workflow.yaml` 的 `defaultWorkflow`（尚未配置流程文件时写 `feature`）；显式指定了当前项目流程里不存在的工种时报错并列出可用工种。
   - `nextStep`、`sessionStage`、派发准备、结算、受保护路径和上下文展示均按任务所属工种的有序阶段列表工作；若任务的 `workflow` 在当前 `workflow.yaml` 中不存在，在派发和状态推导处清晰报告错误。
   - 区分独立审查门禁与非审查 verdict 环节：只有 `report.verdict` 包含 `"pass"` 的环节才受 `verification === "independent"` 门控（`verification !== "independent"` 时跳过）；其他带 `verdict` 的环节（如 `bugfix` 的 `repro`：`[reproduced, not_reproduced, blocked]`）无论 `self` 还是 `independent` 均照常执行。
   - 首次派发决定 Worktree 模式优先级：`workflow.worktree`（若显式声明） > `.knit/config.json` 的 `worktree.enabled`（缺省 `true`），并沿用既有 `record.json.worktreeEnabled` 锁定机制。
   - `knit task show <id>` 展示任务所属工种名称/ID。
3. **默认模板、初始化与设计文档**（`assets/templates/workflow.yaml`、`assets/templates/agents/repro.md`、`assets/templates/agents/investigate.md`、`src/application/init.ts`、`docs/design/DESIGN.md`）：
   - 更新 `assets/templates/workflow.yaml` 为新结构，预置 `feature`（`[implement, review]`）、`bugfix`（`[repro, implement, review]`）、`refactor`（`[implement, review]`）和 `investigate`（`worktree: false`，`[investigate]`）。
   - 新增简洁实用的 `assets/templates/agents/repro.md`（先复现并产出失败用例/运行证据，不提前修改业务实现；无法复现直接给 `not_reproduced`）与 `assets/templates/agents/investigate.md`（只读查证代码与历史，输出带 `文件:行号` 和命令输出的结论，不改代码），并在 `init.ts` 的核心模板列表中登记（升级时同 `implement.md`/`review.md` 一样保留项目已有副本、缺失时补齐）。
   - 同步更新 `docs/design/DESIGN.md` 中涉及 `workflow.yaml`、`task.md` 字段、模板清单与 `init`/派发/审查门控的章节。
4. **测试更新与补充**：将 `test/` 下所有工作流夹具迁移至新结构，并补充多工种解析校验、行号报错、`repro` 非审查 verdict 门控、`workflow.worktree: false` 覆盖、`task new --workflow` 及新模板初始化的测试。

边界与限制：
- **不要修改本仓库根目录下的 `.knit/workflow.yaml`、`.knit/agents/*`、`.knit/config.json` 和 `.knit/standards/*`**（管理本仓库的安装版 Knit 仍使用旧版解析器且保护这些路径；本仓库自身副本将在本任务交付并全局安装后再升级）。
- 不包含“默认连续推进 / `--step`”（属子任务 2）、不包含审查 `Attention` 与防削弱门禁（属子任务 3）、不包含全局安装（`npm run pack:install`）。

## 完成条件

### Requirement: 原子 stages 与 workflows 工种契约解析校验
`.knit/workflow.yaml` 使用顶层 `stages` 映射定义原子环节，使用 `workflows` 映射与 `defaultWorkflow` 编排工种流程，并拒绝旧版单列表写法及各类结构/语义错误且给出准确行号。

#### Scenario: 合法多工种配置解析与校验通过
- GIVEN 一份包含顶层 `stages`（`investigate`、`repro`、`implement`、`review`）、`workflows`（`feature`、`bugfix`、`refactor`、`investigate`）与 `defaultWorkflow: feature` 的 `.knit/workflow.yaml`
- WHEN 运行 `parseWorkflow` 或 `knit workflow validate`
- THEN 校验通过并解析出全部原子环节定义与各工种的有序阶段列表及 `worktree` 覆盖设置
- AND `knit workflow show` 展示默认工种、各工种阶段链及对应原子环节配置

#### Scenario: 旧版单列表写法与非法引用被拒绝并带行号
- GIVEN `.knit/workflow.yaml` 使用旧版数组形式 `stages: [...]`，或 `workflows` 引用未定义的阶段 ID，或 `defaultWorkflow` 指向不存在的工种，或某工种内 `onVerdict` 跳转到不属于该工种的阶段，或某工种回退环缺少上限
- WHEN 运行 `parseWorkflow` 或 `knit workflow validate`
- THEN 解析失败，返回稳定问题码与准确行号，不返回部分生效的流程定义

### Requirement: 任务按工种执行并正确区分审查门禁与 Worktree 策略
任务支持声明所属工种，按该工种的阶段顺序推进，正确区分审查门禁与非审查 verdict 环节，并尊重工种级 `worktree` 覆盖。

#### Scenario: 创建任务记录工种且缺失字段兼容归档任务
- GIVEN 项目配置了默认工种 `feature` 及 `bugfix`、`investigate`
- WHEN 运行 `knit task new --title "修复边界" --workflow bugfix` 与不带 `--workflow` 的 `knit task new`
- THEN 前者 `task.md` 写入 `workflow: bugfix`，后者写入 `workflow: feature`
- AND 指定不存在的 `--workflow unknown` 时命令报错拒绝创建并列出可用工种
- AND 读取缺少 `workflow` 字段的已有/归档 `task.md` 时按 `defaultWorkflow` 正常解析

#### Scenario: bugfix 工种的 repro 环节在 self 验证下仍执行且 not_reproduced 直接收尾
- GIVEN 一个 `workflow: bugfix`、`verification: self` 的就绪任务，其 `bugfix` 流程为 `[repro, implement, review]`，其中 `repro` 声明 `verdict: [reproduced, not_reproduced, blocked]` 且 `onVerdict.not_reproduced: deliver`，`review` 声明 `verdict: [pass, changes_requested, blocked]`
- WHEN 计算 `nextStep` 并依次推进
- THEN 首步进入 `repro`（不会被 `verification: self` 跳过）
- AND 当 `repro` 返回 `not_reproduced` 时 `nextStep` 直接进入 `close`（跳过 `implement` 与 `review`）
- AND 当 `repro` 返回 `reproduced` 时进入 `implement`，`implement` 完成后跳过 `review` 直接进入 `close`（若 `verification: independent` 则继续进入 `review`）

#### Scenario: investigate 工种覆盖 worktree 为 false 时直接在当前检出只读执行
- GIVEN 项目 `.knit/config.json` 中 `worktree.enabled` 为 `true`，`investigate` 工种配置 `worktree: false` 且 `stages: [investigate]`
- WHEN 首次派发一个 `workflow: investigate` 的任务
- THEN 派发准备不创建独立 Git Worktree，直接使用项目当前检出，并将 `record.json.worktreeEnabled` 记为 `false`

### Requirement: 默认模板、初始化与设计文档同步更新
`knit init` 生成新版多工种 `workflow.yaml` 与 4 份角色模板（`implement.md`、`review.md`、`repro.md`、`investigate.md`），并与设计文档和全量测试保持一致。

#### Scenario: 空目录初始化生成完整新版模板并通过校验
- GIVEN 一个空目录
- WHEN 运行 `knit init` 并对生成结果执行 `knit workflow validate`
- THEN 生成新版 `.knit/workflow.yaml` 及 `.knit/agents/` 下的 `implement.md`、`review.md`、`repro.md`、`investigate.md`
- AND 流程校验通过，无未知字段或缺失角色文件问题
- AND `docs/design/DESIGN.md` 已同步更新且无与新结构冲突的描述

构建与验证命令：
- 运行 `npm run typecheck` 通过（退出码 0）
- 运行 `npm run build` 通过（退出码 0）
- 运行全量 `npm test` 全部通过（退出码 0）

## 待澄清

无。

## 相关资料

- `.knit/tasks/12-05-task/design.md#1-原子环节与工种工作流（子任务-1）` — 本子任务的设计规格与目标配置样例
- `src/contracts/workflow.ts` — 工作流配置 schema 与 Agent 规格
- `src/domain/workflow.ts` — 工作流 YAML 解析、行号追踪与语义校验
- `src/contracts/task.ts` — 任务 frontmatter 与运行记录 schema
- `src/domain/progress.ts` — `nextStep`、`sessionStage` 与审查门控逻辑
- `src/application/run-prepare.ts` — 派发准备与 Worktree 决策
- `src/application/init.ts` — 核心模板清单与初始化/升级行为
- `assets/templates/workflow.yaml` — 待升级的默认工作流模板
- `docs/design/DESIGN.md#6-流程与角色文件` — 待同步更新的流程与模板设计说明

## 结果

已将工作流契约重构为顶层 stages 原子环节字典与 workflows 工种编排映射（默认预置 feature、bugfix、refactor、investigate），为 task.md 与任务创建入口新增 workflow 字段并兼容缺失字段的旧归档，区分审查 pass 门禁与 repro 非审查 verdict 环节，支持工种级 worktree 覆盖，新增 repro.md 与 investigate.md 角色模板并同步更新 docs/design/DESIGN.md 与全部测试夹具。独立审查（antigravity，r-d0aa8ec046e5）结论 pass，未改动文件。验证：npm run typecheck、npm run build 通过；全量 npm test 在实现环节沙箱外通过（tests 736 / pass 726 / fail 0 / skipped 10）；审查环节在沙箱内复验全部 6 个验收场景及非受限测试通过。注：本仓库根目录 .knit/workflow.yaml 与 .knit/agents/ 受当前安装版保护未动，待本任务交付并全局安装新版后再升级。
