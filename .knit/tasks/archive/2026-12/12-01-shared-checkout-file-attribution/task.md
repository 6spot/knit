---
id: k-74d9008ab408
title: 在共享工作目录按任务登记改动文件
status: delivered
stage: null
verification: independent
parent: null
dependsOn:
  - k-25b1d4b6078a
priority: P2
createdAt: 2026-12-01T01:17:36.527Z
---

## 目标与范围

让在项目当前检出中执行的任务能回答“这个任务改了哪些文件”。两个任务同时改不同文件时，用户授权交付其中一个任务，Knit 自动选出该任务的文件，另一个任务和用户自己的工作留在当前目录。

执行者在已有执行报告中明确列出本轮实际改动的具体文件路径。结算时，用本轮前后快照核对这些路径，把报告列出且确实发生变化的文件写入现有 `record.json` 的 `runs[].changedPaths`。主会话补录沿用 `knit task close --paths` 和顶层 `changedPaths`，任务展示和交付按两处路径的去重结果处理。新增的归属记录文件数为 **0**，包括本地运行目录。快照也用于既有的 `HEAD` 和受保护路径检查，这些检查依据完整的快照差异。

共享目录以整份文件为交付单位，包括文件里原有的未提交手改。需要分别交付同一文件中不同修改的任务，从开始就使用各自的独立 Worktree。按任务实际执行位置选择归属方式，独立 Worktree 通过自身的前后快照登记改动。

## 完成条件

### Requirement: 共享工作目录按任务登记并交付整份文件

#### Scenario: 两个任务和用户同时改不同文件

- GIVEN A、B 在同一检出中执行，两轮快照的时间重叠。A 修改并报告 `a.ts`，B 修改并报告 `b.ts`，用户同时手改 `README.md`
- WHEN 两次执行结算，查看两个任务，预览并授权交付 A
- THEN A 的改动文件只有 `a.ts`，B 的改动文件只有 `b.ts`，各计一个文件
- AND A 的预览和实际提交中，业务文件只有 `a.ts`。`b.ts` 和 `README.md` 的改动留在工作区，用户一次交付授权即可完成

#### Scenario: 按本轮执行报告核对路径并跨轮去重

- GIVEN 实现和审查先后实际修改并报告 `a.ts`，报告还提及一个只读参考文件。用户在同一时段另改一个文件，主会话通过 `--paths` 补录自己为该任务修改的 `main.ts`
- WHEN 执行结算并查看任务记录和文件清单
- THEN 两轮执行的 `changedPaths` 各自只登记 `a.ts`，主会话补录保存在顶层 `changedPaths`，任务展示 `a.ts` 和 `main.ts` 共两个文件
- AND 归属结果使用已有执行报告、快照和任务记录，新增归属记录文件为 0 个

#### Scenario: 共享目录里的同一文件整份交付

- GIVEN A 在共享目录修改 `config.ts` 的超时，B 修改同一文件的重试次数，两者都报告实际改过 `config.ts`，该文件还有用户原先未提交的修改
- WHEN 两次执行结算，随后交付 A
- THEN 两个任务各自计入一个 `config.ts`，A 的提交包含工作目录中这份文件的完整内容，包括超时、重试和用户原有的修改

#### Scenario: 独立 Worktree 分别交付同一文件的修改

- GIVEN A、B 使用各自的独立 Worktree，分别修改 `config.ts` 的超时和重试次数
- WHEN 两次执行结算并先交付 A
- THEN 两个任务从各自的工作树快照登记 `config.ts`，A 的提交只包含超时修改，B 的重试修改保留在 B 的工作树

验证使用临时 Git 仓库和测试执行者走正常派发、结算和交付入口。核对任务记录、`knit task show`、交付预览、Git 中的实际提交和交付后的工作区。按仓库核心链路约定运行类型检查、构建和全量测试，独立审查核对归属与提交范围。

## 待澄清

## 相关资料

- [支持按项目关闭任务工作树和自动建分支（k-25b1d4b6078a）](../archive/2026-12/11-30-project-worktree-switch/task.md)
- [执行报告要求](../../../assets/templates/agents/implement.md) · [执行结算](../../../src/application/run-finish.ts) · [任务文件清单与交付](../../../src/application/delivery.ts)
- [现行设计](../../../docs/design/DESIGN.md) · [开发与验证约定](../../../AGENTS.md)

## 结果

共享检出在每轮结算时，将执行报告末尾 JSON 的 changedPaths 与本轮前后快照的差异取交集，登记到 runs[].changedPaths；省略或空清单登记零个文件。主会话仍可用 task close --paths 补录，展示和交付时合并去重。共享检出按整份文件交付，独立 Worktree 使用自己的快照；HEAD 与受保护路径始终核对完整差异。复用已有报告、快照和 record.json，新增归属记录文件为 0。四项验收均在临时 Git 仓库通过正常派发、结算和交付验证，涵盖不同文件并发、跨轮去重与补录、共享同一文件的完整提交、独立工作树分开提交。Antigravity 独立审查通过，补齐规则措辞与测试断言。主会话在审查后的任务工作树复核 typecheck、build、git diff --check 和全量 npm test：712 项，705 通过、0 失败，7 项跨文件系统测试因未配置第二个文件系统目录而跳过。
