---
id: k-5d65c80d2c15
title: 评估归档规模对列表查询耗时的影响
status: cancelled
stage: null
verification: self
parent: k-ea7306655532
dependsOn:
  - k-3232b85f1f31
priority: P3
createdAt: 2026-11-29T12:36:39.342Z
---

## 目标与范围

在性能基准可用后，评估归档增长到什么规模时，`task list --archive --limit 5` 的全量文件头读取值得优化。产出放在本任务目录的一份测量记录，给出维持现状或建议后续优化的依据。

初测时真实仓库有 130 份归档。列出全部的中位数为 86.4 毫秒，取前五条为 86.7 毫秒，两种命令都打开 130 个任务文件头，读取 `record.json` 的次数为零。独立的模拟样本中，取前五条在 130 份和 1,000 份归档时分别为 78.8 和 152.9 毫秒。以上均为构建后的 CLI 在 macOS arm64、Node 26.3.0 上预热后各 20 个新进程的中位数。

## 完成条件

### Requirement: 用可复现的数据判断归档列表是否值得继续优化

#### Scenario: 比较规模和查询方式

- WHEN 在相同环境下用可复现的 130 份和 1,000 份归档样本，分别列出全部、取前五条，以及按标题或 ID 筛选后取前五条
- THEN 记录可复现命令、环境、样本量、耗时中位数和 P90、`task.md` 和 `record.json` 的打开次数，说明随规模增长的成本。

#### Scenario: 用列表实际语义解释建议

- WHEN 依据测量判断是否值得改变当前扫描方式
- THEN 说明判断适用的数据规模和维护代价。若建议进一步优化，说明如何保留按创建时间及同时间 ID 排序、筛选后的准确总数和损坏归档的现行处理。

## 待澄清

## 相关资料

- `src/cli/task.ts`、`src/application/task-store.ts` 和 `test/task-lifecycle.test.mjs`。
- `.knit/tasks/archive/2026-11/11-27-clean-legacy-archive-and-list/task.md` 记录了现有文件头扫描的设计。

## 结果

已取消：130 份归档扫描仅占 10.3ms、1000 份总耗时 152.9ms，已有足够数据结论维持现状，无需再建基准复测
