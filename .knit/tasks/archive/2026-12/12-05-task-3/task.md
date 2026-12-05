---
id: k-ec70f9ca989d
title: run start 默认连续推进工作流并支持 --step 单步模式
status: delivered
stage: null
workflow: feature
verification: independent
parent: k-575ddb4a57bd
dependsOn: []
priority: P1
createdAt: 2026-12-05T03:10:39.406Z
---

## 目标与范围

将 `knit run start <id>` 的默认行为升级为**沿任务所属工种工作流自动连续推进**，直到全部必需环节完成或遇到需要主会话/人工介入的停机条件才一次性唤醒主会话；显式传入 `--step`（Pi 工具 `knit_run` 传入 `step: true`）时保留单步执行模式。

核心设计依据：`.knit/tasks/12-05-task/design.md#2-默认连续推进与---step-单步模式（子任务-2）`。

具体要求：

1. **派发入口与参数作用域**（`src/cli/run.ts`、`src/adapters/pi/bridge.ts`、`src/application/run-control.ts`）：
   - `knit run start <id>` 默认启用连续推进；新增 `--step` 开关仅执行当前下一个环节后停止。Pi 桥接工具 `knit_run` 的 `start` 动作同步新增可选布尔参数 `step`（`step: true` 时传入 `--step`）。
   - 单次派发覆盖参数（`--model`、`--thinking`、`--instruction`、`--instruction-file`、`--fresh`、`--stage`）**只作用于首轮派发环节**，后续自动续派的环节回到 `workflow.yaml` 的常规配置与续聊策略，不泄漏上轮的 `--instruction`/`--fresh`/`--model`。
   - 首轮派发仍在 `knit run start` 返回前同步完成前置校验、Worktree 准备与首环节登记，确保环境或配置问题立即报错，不静默失败。
2. **无常驻守护进程的连续推进协调器**（`src/application/run-control.ts`、`src/cli/run.ts`）：
   - 非 `--step` 模式下，在任务运行目录（`.knit/.runtime/` 下）登记轻量任务级推进状态（含协调进程 PID/startTicks、初始 sessionDefaults、本轮已推进的运行 ID 列表及停机/续派失败原因）并启动 detached 协调子进程（任务推进停机后立即退出，无常驻服务）。
   - 当前批次全部结算后，协调器重新读取任务、流程和配置，判定停机条件：
     - **立即停机**：收到取消信号；刚结束的单执行器环节失败（`failure !== null`）或返回 `blocked`；`nextStep` 为 `close`、`arbitrate`、`limit` 或 `running`。
     - **自动续派**：上述停机条件均未命中且 `nextStep.kind === "stage"` 时（如 `repro(reproduced) → implement`、`implement → review`、单执行器 `review(changes_requested) → implement` 未达上限），自动调用 `startRun` 派发下一环节并继续等待；若续派准备失败（`problems` 非空），记录原因并停机。
   - 复用既有文件锁与原子写原语，保证取消、等待与协调器切环节之间无竞态丢状态；过期推进状态文件纳入现有交付后 `.runtime` 清理。
3. **等待、状态展示、唤醒汇总与一键取消**（`src/application/run-control.ts`、`src/application/session-context.ts`、`src/cli/run.ts`、`src/adapters/pi/bridge.ts`）：
   - `knit run wait <id>` 在连续推进运行期间跨环节持续等待（包含上一环节已结算、协调器正在启动下一环节的短暂间隙），直到推进停机或达到 `--timeout`；若协调进程异常退出且无活跃执行者，`wait` 及时检测退出并报告，不死等。
   - 连续推进跨过 2 个及以上环节并停机时，`knit run wait` 输出与 Pi 唤醒通知（`piNoticeLines`）列出本轮经过的环节链（例如 `实现 → 审查(pass)` 或 `复现(reproduced) → 实现 → 审查(pass)`）、最终结论、报告位置和下一步建议；单步或仅跑了 1 个环节时保持简洁输出。
   - `knit run cancel <id>` 先标记/停止连续推进协调器（确保不再派发后续环节），再按既有逻辑取消并结算正在运行的执行者；`knit task ready`/`close`/`cancel` 在协调器仍活跃时同样拒绝操作。
   - Pi 桥接等待返回时按本轮连续推进新结束的全部运行登记 `appendUsage`（按运行 ID 去重，不漏记前置环节用量）。
4. **文档与测试**：
   - 同步更新 `docs/design/DESIGN.md` 第 7 节、第 9 节（`run start --step`、连续推进停机条件、等待/取消与唤醒汇总）和 `assets/templates/workflow.yaml` / `.agents/plugins/knit/rules/AGENTS.md`（若涉及命令说明）。
   - 迁移既有依赖“单步停止”的测试（显式加 `--step` 或适配），并补充完整测试覆盖连续推进全链路、停机边界、单次覆盖不泄漏、`--step` 单步、一键取消与协调器异常退出恢复。

边界与限制：
- **不要修改本仓库根目录下的 `.knit/workflow.yaml`、`.knit/agents/*`、`.knit/config.json`、`.knit/standards/*` 和 `.agents/plugins/knit/*`**（均受执行者写保护；宿主入口模板如需更新请改 `assets/templates/` 下对应模板）。
- 不包含审查 `Attention` 与防削弱门禁（子任务 3）、不包含 CLI `--json` / `task cancel --preview`（子任务 4）、不包含 `scripts/eval/`（子任务 5）、不包含全局安装（`npm run pack:install`）。

## 完成条件

### Requirement: `knit run start` 默认连续推进工作流直至停机条件
不带 `--step` 调用 `knit run start <id>` 时，自动沿任务工种工作流连续推进多个环节，直到到达终态或需要人工/主会话介入的条件后一次性结束等待并唤醒。

#### Scenario: `implement → review(pass)` 与自动返工全链路连续跑通
- GIVEN 一个 `verification: independent`、`workflow: feature` 的就绪任务，审查首轮返回 `changes_requested`、第二轮实现后审查返回 `pass`
- WHEN 运行 `knit run start <id>` 并等待 `knit run wait <id>` 返回
- THEN 自动依次执行 `implement → review(changes_requested) → implement → review(pass)`，中间不提前退出等待
- AND `knit run wait` 返回最终 `close` 下一步提示，并展示本轮经过的环节链摘要与最新报告路径

#### Scenario: 命中停机条件时立即停止自动推进
- GIVEN 任务分别处于以下场景：单执行器环节失败、`review` 或 `repro` 返回 `blocked`、`repro` 返回 `not_reproduced`（跳转 `deliver`）、并行审查批次出现分歧（`arbitrate`）、或达到返工上限（`limit`）
- WHEN 自动连续推进结算该环节后
- THEN 协调器立即停止且不再派发后续环节，进程退出
- AND `knit run wait` 返回对应的停机状态与下一步处理指引

#### Scenario: 首轮单次覆盖参数不泄漏至后续自动派发环节
- GIVEN 运行 `knit run start <id> --instruction "修复边界" --fresh --model <覆盖模型>`
- WHEN 首轮环节正常结束并自动续派下一环节
- THEN 仅首轮环节收到该修改指令、全新会话标记与模型覆盖
- AND 后续自动派发环节沿用工作流常规模型与续聊配置，不含首轮修改指令

### Requirement: `--step` 单步模式与一键取消
支持通过 `--step` 退回单环节执行，并支持随时通过 `knit run cancel <id>` 干净终止整条连续推进链。

#### Scenario: `--step` 仅运行当前单个环节即停止
- GIVEN 一个 `verification: independent`、`workflow: feature` 的就绪任务
- WHEN 运行 `knit run start <id> --step`（或通过 Pi 工具 `knit_run(action="start", step=true)`）并等待 `knit run wait <id>`
- THEN 仅执行 `implement` 环节并立即停止，不自动派发 `review`

#### Scenario: `knit run cancel` 同时终止活跃执行与后续自动推进
- GIVEN 一个正在连续推进的任务正处于 `implement` 环节
- WHEN 运行 `knit run cancel <id>`
- THEN 连续推进协调器被标记停止并退出，当前 `implement` 执行被取消并结算为失败
- AND 不会继续自动派发 `review` 或其他后续环节

### Requirement: 协调器异常退出可感知且不死等，设计文档与全量测试同步通过
连续推进的异常恢复、文档说明与全量回归测试均完整通过。

#### Scenario: 协调进程异常消失时 `knit run wait` 及时退出并报告状态
- GIVEN 一个连续推进中的任务，其协调进程在环节切换间隙意外终止且无活跃执行者
- WHEN 运行 `knit run wait <id>`
- THEN `knit run wait` 检测到协调进程已退出后结束等待（不无限挂起）并返回当前真实任务状态

构建与验证命令：
- 运行 `npm run typecheck` 通过（退出码 0）
- 运行 `npm run build` 通过（退出码 0）
- 运行全量 `npm test` 全部通过（退出码 0）

## 待澄清

无。

## 相关资料

- `.knit/tasks/12-05-task/design.md#2-默认连续推进与---step-单步模式（子任务-2）` — 本子任务设计规格
- `src/application/run-control.ts` — 派发、等待与取消控制核心
- `src/application/run-prepare.ts` — 环节派发准备与参数覆盖
- `src/application/run-finish.ts` — 环节结算
- `src/application/runtime-cleanup.ts` — 交付后 `.runtime` 过期目录与状态文件清理
- `src/application/session-context.ts` — 状态展示与 Pi 唤醒通知生成
- `src/domain/progress.ts` — `nextStep` 状态机推导
- `src/cli/run.ts` — `knit run start/wait/status/cancel` 命令定义
- `src/adapters/pi/bridge.ts` — Pi `knit_run` 工具、等待与用量登记
- `docs/design/DESIGN.md#7-执行` — 待同步更新的执行与等待设计
- `docs/design/DESIGN.md#9-命令与工具` — 待同步更新的命令与 Pi 通知设计

## 结果

已将 knit run start 默认行为升级为沿工种工作流自动连续推进（显式 --step / Pi knit_run step: true 走单步模式），协调状态保存在首个执行目录的 coordinator.json 并由无常驻守护进程的后台协调器推进，支持跨环节等待与环节链唤醒汇总、单次覆盖参数仅作用于首轮、停机边界（close/arbitrate/limit/blocked/失败/取消）即停、一键取消同步终止协调器与执行者以及协调器异常退出可感知不死等；同步更新 docs/design/DESIGN.md、模板与全部测试。独立审查（antigravity，r-6d9587213850）结论 pass，期间直接修复 2 处边界缺陷（Pi 桥接复合 bash 在环节切换间隙取消回执识别、waitRun 退出前 record/coordinator 读取顺序竞态）并补齐回归测试。主会话在非沙箱 Worktree 复跑全量验证通过：npm run typecheck、npm run build 退出码 0；npm test tests 744 / pass 734 / fail 0 / skipped 10。
