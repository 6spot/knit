---
id: k-dbe0c69dd646
title: 清理脚本硬编码、死代码与跨模块重复工具
status: delivered
stage: null
workflow: refactor
verification: independent
parent: k-e5dc50fb3de0
dependsOn: []
priority: P2
createdAt: 2026-12-05T07:26:34.581Z
---

## 目标与范围

落地全仓代码清理的「批次 A」：修复发布与评估脚本的硬编码漂移与重复构建、清理生产零引用死代码与死导出、收口跨模块重复常量与基础工具函数，以及合并 `init`/`upgrade` 与 `host-command`/`cli` 的重复骨架。

范围外（留给后续子任务）：
- 不修改 `src/adapters/pi/bridge.ts`、`src/contracts/workflow.ts`、`src/domain/workflow.ts`、`src/domain/progress.ts`、`src/application/run-*`、`src/application/delivery.ts`。
- 不改动 `.knit/tasks/12-05-codebase-cleanup/design.md#后续复核的合理边界` 中列出的合理运行期边界。

## 完成条件

### Requirement: 发布校验与评估脚本不再漏检、重复构建或缺失契约字段
#### Scenario: pack-check 动态校验内置规范与模板且仅构建一次
- WHEN 运行 `npm run pack:check`
- THEN 校验动态扫描 `assets/standards/*.md`（覆盖 `engineering.md`）与完整核心模板，`npm pack --dry-run --json` 传入 `--ignore-scripts` 不再触发第二次构建，已删除的历史路径与文档名已清理，全部检查 PASS

#### Scenario: eval 脚手架对齐 AgentLaunch 契约并修正通过率增益公式
- WHEN 运行 `node --test test/eval.test.mjs` 与 `node scripts/eval/run.mjs --dry-run`
- THEN `run.mjs` 传入 `AgentLaunch.root` 与合法 `checkDispatch` 参数，`report.mjs` 按 `passRate` 计算增益，测试与离线运行全部通过

### Requirement: 生产零引用死代码与跨模块重复工具已清理并收口
#### Scenario: 死代码删除且公共常量与小工具统一复用
- WHEN 核对 `src/infrastructure/paths.ts`、`src/contracts/{primitives,task,host}.ts`、`src/domain/{markdown,task,task-requirements,pitfalls,standards,report}.ts`、`src/application/{init,upgrade,host-command,project-config,session-context}.ts`、`src/adapters/{antigravity,pi}/` 与 `src/cli/`
- THEN 已删除 `paths.ts` 4 个零引用函数及各处死导出，受保护路径/`MIN_AGY_VERSION`/`HOST_SPECS.dispatchMode`/`parseJson`/`isRecord`/`errorText`/`withDirOption`/`createTask(requirement)` 均单一来源复用，无行为回归

### Requirement: 类型检查、构建、打包与全量测试通过
#### Scenario: 跨层契约与共享底层改动后全量回归
- WHEN 运行 `npm run typecheck && npm run build && npm run pack:check && npm test`
- THEN 类型检查、构建、打包检查与全量测试全部通过，无失败用例

## 待澄清

## 相关资料

- `.knit/tasks/12-05-codebase-cleanup/design.md#批次-a` — 批次 A 改动清单与文件行号
- `scripts/pack-check.mjs` — 发布包校验脚本
- `scripts/eval/run.mjs` — 内置规范盲测脚本
- `src/infrastructure/paths.ts` — 待清理死代码的路径模块
- `src/contracts/primitives.ts` — 公共基础工具与契约常量入口
- `src/contracts/host.ts` — 宿主注册表单一事实源

## 结果

已完成批次 A（44 个文件）并通过 Antigravity 独立审查（pass，0 修改）：修复 pack-check.mjs 动态扫描内置规范与核心模板并消除二次构建、对齐 eval 脚手架契约与通过率增益公式、删除 paths.ts 等零引用死代码与死导出、收口受保护路径/MIN_AGY_VERSION/HOST_SPECS.dispatchMode/基础工具/模板写入骨架/CLI 公共选项。主终端全量验证：npm run typecheck、npm run build、npm run pack:check（41 项全过，86 文件）与 npm test（752 项：742 通过、0 失败、10 跳过）全部通过。未验证：scripts/eval/run.mjs --runner pi 真实模型调用（非本任务要求）。
