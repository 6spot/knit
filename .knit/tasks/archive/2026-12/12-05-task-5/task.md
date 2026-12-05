---
id: k-7a4b795dfe08
title: 仓库内 scripts/eval 规范与流程盲测消融脚手架
status: delivered
stage: null
workflow: feature
verification: self
parent: k-575ddb4a57bd
dependsOn: []
priority: P2
createdAt: 2026-12-05T04:20:38.842Z
---

## 目标与范围

在仓库内构建 `scripts/eval/` 内置规范与工种流程的盲测消融评测脚手架（`.knit/tasks/12-05-task/design.md#5-仓库内规范与流程盲测消融脚手架（子任务-5）`），用于后续以实测数据检验 Knit 内置规范（如 `engineering.md`、`discussion.md`）和工种流程的实际收益，零增加 Knit 终端用户复杂度。

具体要求：

1. **目录结构与不入发布包边界**（`scripts/eval/`）：
   - 所有评测脚本与夹具放在 `scripts/eval/` 下，确认 `package.json` 的 `files`（仅 `assets/`、`dist/`）不包含 `scripts/`，不影响发布包体积和行为。
   - 提供清晰入口脚本（如 `scripts/eval/run.mjs`），支持 `--help`、`--dry-run`（或 `--runner mock` 离线验证模式）、`--arms`、`--tasks`、`--replicates`、`--out` 等参数。
2. **3 个小而真实的代表性夹具任务**（`scripts/eval/fixtures/`）：
   - 场景 1（`bugfix`）：一个边界缺陷修复任务（例如解析/边界状态 bug），附独立自动探针测试，校验根因修复而非表面吞错；
   - 场景 2（`refactor`）：一段含冗余防御、单调用方包装壳与重复分支的代码整理任务，附行为等价探针测试 + 静态指标检查（diff 净行数、冗余包装/重复校验减少量）；
   - 场景 3（`feature`）：一个带清晰输入边界约束的小功能实现任务，附功能探针 + 边界错误处理检查。
3. **严格防污染盲测隔离与对照组**：
   - 支持受控切换对照组（默认 3 组：`full` 完整内置规范、`without-engineering` 去掉 `engineering.md`、`minimal` 零内置规范），通过隔离临时目录构造项目环境与受控 `builtinDir`（不修改本仓库 `assets/standards/`）。
   - **盲测净化检查**：生成的候选工作目录路径、任务提示词、夹具文件名中不得出现 `eval`、`test`（指评测元词而非正常代码单测目录）、`judge`、`rubric`、`score`、`compare`、`benchmark`、`candidate`、`arena` 等泄露实验意图的词语，并由脚手架代码做启动前自动防泄漏自检（发现泄漏直接报错拒绝启动）。
   - 输出结构化评测汇总（JSON + 可读 Markdown 对比表）：按对照组统计通过率、中位数指标、diff 增删行数、探针通过数与（真实运行时）耗时/token，并支持预注册裁剪规则评估（例如对比组提升未达阈值则标出未达标）。
4. **离线可测试与严格禁止调用真实模型**：
   - 实现内置模拟执行器（`--runner mock` / `--dry-run`），可完全离线跑通：夹具复制与净化检查 → 3 组对照环境准备 → 模拟产出应用 → 探针测试执行 → diff 指标统计 → Markdown/JSON 报告生成 → 临时目录清理。
   - 在 `test/` 中补充 `test/eval.test.mjs`，端到端验证脚手架的防泄漏自检、对照组构建、探针评分与报告汇总全部在离线模式下快速通过（< 5 秒）。
   - **严禁调用任何真实模型或消耗外部 API**；脚手架预留真实执行器（如 `pi` / `agy`）接入接口，但本任务只完成离线脚手架与文档说明（`scripts/eval/README.md`）。

边界与限制：
- 不修改 `src/`、`assets/`、`docs/design/DESIGN.md` 和本仓库 `.knit/` 受保护配置（与同时推进的其他子任务零文件重叠）。
- 不调用真实模型；不把 `scripts/eval/` 纳入 npm 发布包。

## 完成条件

- `scripts/eval/` 包含可运行的评测入口（`scripts/eval/run.mjs`）、3 个代表性夹具任务及其确定性自动探针测试、防盲测泄漏自检、多对照组隔离 runner 和 Markdown/JSON 评分报告生成器，以及简明使用说明 `scripts/eval/README.md`。
- `node scripts/eval/run.mjs --runner mock` 在离线模式下端到端运行通过并输出对照报告，且自动清理临时工作目录。
- 新增 `test/eval.test.mjs` 覆盖防泄漏自检（含故意构造泄露词被拦截）、对照组规范隔离、探针评分与报告汇总，单文件耗时控制在 5 秒内。
- `package.json` 的 `files` 不含 `scripts/`，`npm run pack:check`、`npm run typecheck`、`npm run build` 和全量 `npm test` 全部通过。

## 待澄清

无。

## 相关资料

- `.knit/tasks/12-05-task/design.md#5-仓库内规范与流程盲测消融脚手架（子任务-5）` — 本子任务设计规格
- `scripts/pack-check.mjs` — 本仓库现有 `scripts/` 脚本风格参考
- `package.json` — 确认发布包 `files` 白名单边界
- `src/application/project-config.ts` — 参考 `loadStandards(root, builtinDir)` 的内置规范目录结构

## 结果

已在 scripts/eval/ 下构建内置规范与工种流程的离线盲测消融脚手架（含 3 个夹具任务 bugfix/refactor/feature 及自动探针、防盲测泄漏预检、三组规范隔离 runner、JSON/Markdown 评分对比与预注册阈值判定、scripts/eval/README.md）及 test/eval.test.mjs。未调用真实模型，package.json 发布白名单不变。验证：node --test test/eval.test.mjs 5/5 通过（374ms），node scripts/eval/run.mjs --runner mock 端到端通过，npm run pack:check PASS（84 个发布文件无禁止文件），npm run typecheck、npm run build 与全量 npm test（tests 749 / pass 739 / fail 0 / skipped 10）全部通过。
