---
id: k-63c057a541c5
title: 清理边界复核确认的兼容尾巴与微末收口项
status: delivered
stage: null
workflow: refactor
verification: self
parent: null
dependsOn: []
priority: P2
createdAt: 2026-12-05T09:46:27.669Z
---

## 目标与范围

收尾「梳理并复核代码中的运行期安全与平台边界（`k-40537c4607ec`）」中确认清理的兼容尾巴与三批重构审查留下的微末收口项：
1. 移除 `src/adapters/pi/bridge-context.ts` 对旧版 `buildSessionProjection?()` 的兼容回退（同步更新 `test/bridge.test.mjs` 与 `test/helpers/bridge.mjs`）。
2. 将 `src/cli/task.ts` 取消任务缺 `--reason` 时的手写英文报错改为中文提示。
3. 将 `src/adapters/antigravity/isolation.ts` 异步命令回收超时时伪造的 `spawnSync ... ETIMEDOUT` 改为清晰超时提示。
4. 清理 `src/application/runtime-cleanup.ts` 与 `src/application/run-usage.ts` 注释中的“旧会话/旧运行”过时措辞，并将 `run-usage.ts` 的 `parseJson` 改直接从 `contracts/primitives.ts` 导入、删除 `project-config.ts` 的临时转导。
5. 将 `src/application/run-lock.ts` 与 `src/application/run-prepare.ts` 中的 `new RegExp(TASK_ID_PATTERN)` 换为预编译 `TASK_ID_REGEX`。
6. 去掉 `src/application/run-execute.ts:57` 的多余可选链 `stored.record?.worktreeEnabled`。
7. 收回 `src/adapters/agents.ts:14` 无外部引用的 `piCommand` 导出。
8. 统一 `src/adapters/antigravity/execution.ts:261` 窗格模式与后台模式对 `PI_*` 环境变量的过滤策略。

## 完成条件

### Requirement: 全部 8 项兼容尾巴与微末收口已完成
#### Scenario: 核对改动与全量回归通过
- WHEN 完成上述 8 项精简并运行 `npm run typecheck && npm run build && npm run pack:check && npm test`
- THEN `buildSessionProjection` 兼容、临时 `parseJson` 转导、重复正则构造与冗余可选链已清除，窗格与后台 `PI_*` 过滤一致，全量构建、打包与测试全部通过

## 待澄清

## 相关资料

- `.knit/tasks/12-05-review-runtime-boundaries/task.md` — 9 项运行期边界复核记录

## 结果

已完成全部 8 项边界复核确认的兼容尾巴与微末收口改动（13 个文件）：移除 bridge-context.ts 旧版 buildSessionProjection 兼容及对应测试、将 task cancel 缺 --reason 报错改为中文、清理 isolation.ts 异步回收超时伪造的 spawnSync ETIMEDOUT 诊断、清理 runtime-cleanup.ts 与 run-usage.ts 过时注释并移除 project-config.ts 的 parseJson 转导、run-lock.ts 与 run-prepare.ts 改用预编译 TASK_ID_REGEX、收敛 run-execute.ts 多余可选链、收回 agents.ts 的 piCommand 导出、统一 antigravity/execution.ts 窗格与后台模式对 PI_* 变量的过滤。验证：git diff --check、npm run typecheck、npm run build、npm run pack:check（91 文件 clean）与全量 npm test（751 项：741 通过、0 失败、10 跳过）全部通过。
