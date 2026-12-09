---
id: k-7899c2df122a
title: 面向智能体规范文本的多模型盲法消融实测
status: delivered
stage: null
workflow: feature
verification: self
parent: null
dependsOn: []
priority: P2
createdAt: 2026-12-07T14:50:25.426Z
---

## 目标与范围

用真实模型的**三维对抗验证与盲法消融实验**替代主观臆测，实证检验面向智能体的非结构化文本（仓库根目录 `AGENTS.md`、项目开发规范、避坑清单、角色模板及内置 `assets/standards/engineering.md`、可选 `assets/standards/discussion.md`）在强/弱两类模型上的真实收益与上下文成本，确定哪些文本值得保留、哪些应转为带修复提示的机械检查、哪些应裁剪或改为按需加载。

完整实验设计与对抗验证协议见本任务目录下的 `plan.md`。核心约定如下：

1. **已核实的现状基线与明确排除项（不做、不按此假设优化）**：
   - 不以“源码缩减一半且功能如旧”为目标（Knit `src/` 12,194 行是调度与隔离运行时，且 12 月 5 日刚完成集中瘦身，不能对标纯提示词仓库 `pstack`）。
   - 机械检查仅覆盖无争议硬边界（分层依赖、禁止跨适配器互导、`any`、`import * as`、类型内 `import()`、空壳 barrel，以及无误伤的精准版 `prefer-const` 与 `no-else-return`），**不全仓硬禁 `let` / `else`**（`development.md` 仅约束新代码，现有 `src/` 已有 60 处合理 `let` 与 15 处 `else`）。
   - 压缩 `AGENTS.md` 时保留本仓库 dogfooding 运维红线（`pack:install`、`knit upgrade` 与 `knit init --force` 边界）；`.agents/plugins/knit/rules/AGENTS.md`（仅 9 行）保持不变；`.knit/standards/pitfalls.md` 仅合并与 `development.md` 重复的测试条目，不盲删有效经验项。
   - 不为凑行数破坏既有只读与诊断能力：不动 `src/adapters/antigravity/isolation.ts` 的只读预检 `preflightWorkspace`（支撑 `knit workflow validate --env`），不删 `src/domain/workflow.ts` 的行号索引 `SourcePositions` 或降级细粒度错误提示，不强合已共用 `desktop-host-hook.ts` 的宿主声明文件，不把真实 I/O 与回滚边界的 `try/catch` 误判为过度防御。

2. **三维对抗验证架构（详见 `plan.md`）**：
   - **模型能力对抗**：同一对照组同时在「主力强模型」与「轻量/较弱模型」上跑，检验“极简地图 + 带修法机械检查”是否兼顾强模型效率与弱模型稳定性。
   - **压力任务与隐藏探针对抗**：在本仓库干净提交的隔离克隆上运行 2 道跨模块/根因反过度防御压力任务（T1、T2；可选加跑 T3 测 `discussion.md`），先用 **Stage 0 标定探路（4 次运行）**确认不存在 100% 天花板效应后再进全量运行。
   - **异构双裁判盲审与交叉质证**：客观硬指标（60 分）+ 2 个跨家族裁判模型独立盲审（40 分，扣分须附 `文件:行号` 证据，分差 ≥ 6 分或核心判定相反时触发匿名交叉质证）。
   - **4 个正交对照组**：A（Full 现状）/ B1（精简闭环，不含 `engineering.md`）/ B2（精简闭环 + `engineering.md`，单变量消融）/ C（Minimal 极简对照）。

3. **已确认的实验配置与授权（2026-12-09 用户确认并授权由主会话直接执行，不走 workflow 派发）**：
   - **执行模型（全走 Pi，`thinking: high`）**：`magpie/remote/codex/gpt-6.2-sol`（主力强模型）vs `magpie/group/deepseek`（对比模型）。
   - **异构双盲审裁判**：Pi `magpie/remote/group/astra`（`thinking: high`）+ Antigravity `gemini-4-neon-high`（`thinking: high`），跨家族且均不等于被测执行者。
   - **轨道与重复次数**：聚焦 `implement` 热路径（T1 跨层增量 + T2 根因反过度防御，T3 `discussion.md` 本轮延后），`R = 2`；先跑 Stage 0（4 次探路，确认无天花板效应）再跑 Stage 1（32 次执行 + 双裁判盲审与争议质证）。

范围边界：
- **范围内**：完成对抗验证任务/探针与防泄漏脚本准备；先跑 Stage 0 标定探路，确认有区分度后按授权运行 Stage 1 盲法消融与双裁判盲审；输出脱敏报告、评分卡、会话文件读取审计与分层去留建议；将实测环境、样本范围与观察结论写入 `docs/VALIDATION.md`。
- **范围外**：本任务**不直接删改**正式的 `AGENTS.md`、`.knit/standards/`、`assets/standards/`、`assets/templates/` 或 `.knit/agents/`，也不在本任务中落地长期 `scripts/lint-code.mjs` 或重构生产源码；正式裁剪与机械检查落地待实测结论确认后另行处理。
- **执行与安全边界**：
  - 调用真实模型前须取得用户明确授权，明确模型列表、裁判模型与调用上限。
  - 所有对照组的文本裁剪与临时机械检查仅在隔离临时工作区中构造，不得修改主检出受保护路径（`.knit/standards/`、`.knit/workflow.yaml`、`.knit/config.json` 及角色文件）。
  - 每次运行前必须通过防信息泄露检查，盲审输入须彻底去除分支名、SHA、组别与模型标识。

## 完成条件

- `plan.md` 中的预注册方案（任务 T1/T2 及可选 T3、4 个对照组、模型与双裁判清单、重复次数、评分 Rubric、预注册裁剪阈值）在开跑前已锁定且经用户确认。
- 完成 Stage 0 标定探路并记录核验结果（确认任务不存在满分天花板效应且防泄漏/采集链路正常），再按确认矩阵完成 Stage 1 全部隔离运行。
- 所有运行的防泄漏自检通过，保留每轮客观指标（硬探针通过率、分层与静态合规、净行增删、返工/失败次数、耗时、token）及会话文件读取审计（实际打开 vs 仅系统注入）。
- 完成异构双模型盲审评分与争议样本交叉质证，并在任务目录输出完整的 `report.md` 与 `report.json`，按预注册规则明确给出：
  - 本仓库规范（`AGENTS.md`、`.knit/standards/`、角色模板）与 Knit 内置分发规范（`assets/standards/engineering.md` 及若测了的 `discussion.md`）各自的保留/压缩/按需加载结论；
  - 强/弱模型表现分化的具体样本证据；
  - 重复出现的失败模式中应转化为测试或 Lint 规则的清单。
- 若本任务同步扩展了 `scripts/eval/` 脚手架，离线模拟（`node scripts/eval/run.mjs --dry-run`）与对应测试（`node --test test/eval.test.mjs`）均通过，且 `npm run pack:check` 确认 `scripts/` 不进入发布包。
- 将本次对抗实测的环境、样本边界、观察结论与待验证项写入 `docs/VALIDATION.md`。

交付形式：
- 实测报告与原始汇总保留在任务目录；按用户授权将 `docs/VALIDATION.md`（及若扩展了 `scripts/eval/` 时的脚本与测试改动）通过任务分支提交归档。

## 待澄清

无。

## 相关资料

- `scripts/eval/README.md` — 核对现有内置规范盲测脚手架的对照组设计、泄漏自检规则、判分方式与执行器边界
- `scripts/eval/run.mjs` — 查看现有 Pi 执行器接入、隔离临时工作区准备与结果采集方式，评估可复用部分
- `docs/VALIDATION.md#2026-12-05 多工种升级与内置规范盲测` — 核对已有小夹具单次实测的基线数字与已记录的待验证项

## 结果

已完成 Stage 0 标定（8 轮）与 Stage 1 全量多模型对抗盲法消融（32 轮零超时零异常：magpie/remote/group/sol 与 magpie/group/deepseek × A/B1/B2/C × T1/T2 × R=2）及全部 32 份异构双裁判盲审（Pi astra + Antigravity gemini-4-neon-high，5 份争议交叉质证均收敛）。结论：A(21.1 KB) 在两类模型均未达保留门槛且多耗 15.5%–38.0% token；assets/standards/engineering.md(4.4 KB) 双模型单变量消融均未达标（sol +1.0、deepseek -1.1）；B1(5.6 KB 精简地图 + 架构/Lint 闭环) 在 deepseek 取得 95.6 分（对比 C +4.5 分且省 7.4% token、0 越界改文档）。完整评分卡已写入任务目录 report.md/report.json，实测记录已写入 docs/VALIDATION.md。
