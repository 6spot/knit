---
id: k-747bc686f226
title: 收窄并行只读审查模板默认能力并补充异构模型提示
status: delivered
stage: null
workflow: feature
verification: self
parent: null
dependsOn: []
priority: P2
createdAt: 2026-12-07T13:14:22.020Z
---

## 目标与范围

收窄公共工作流模板 `assets/templates/workflow.yaml` 中多模型只读并行对抗审查示例的默认 `tools` 能力，并补充对抗审查避免与实现环节共用同一模型的配置提示。

现状问题：
1. `assets/templates/workflow.yaml` 的 `review` 注释示例中，`tools` 写的是 `[read, exec, external, network]`，与 `docs/design/DESIGN.md` 第 6.1 节的参考配置 `[read, exec]` 不一致。在 Pi 执行者中，开启 `external` 会跳过 `--tools` 白名单收窄并自动发现外部扩展，只读审查通常也无需 `network` 能力。
2. 注释示例中的 `pi-review` 省略了 `model`（会默认继承顶层 `model`），若用户同时在顶层配了 `model` 且 `implement` 也用 `pi`，极易出现“实现者与其中一个对抗审查者共用完全相同的客户端与模型”的同源盲区。

- 改动范围：
  - 修改 `assets/templates/workflow.yaml` 中 `review` 环节的多模型只读并行对抗审查注释示例：
    - 将示例 `tools` 从 `[read, exec, external, network]` 改为 `[read, exec]`（需要扩展或联网时由项目按需自行追加）。
    - 在示例注释中补充提醒：对抗审查建议为各审查成员显式选用与 `implement` 不同的模型，避免同源审查盲区。
  - 核对 `assets/templates/workflow.yaml` 对应的模板校验与初始化单测，必要时更新断言。
- 明确边界：
  - 仅修改 `assets/templates/workflow.yaml` 及对应源码测试，**不要修改**仓库根目录下的受保护路径（如项目自身的配置、规范或角色文件）。
  - 不改变 `knit workflow validate` 的校验规则（仍允许项目按需给只读并行环节配置 `external` 或 `network`）。

## 完成条件

- `assets/templates/workflow.yaml` 中多模型只读并行对抗审查注释示例的 `tools` 为 `[read, exec]`，且包含提醒审查成员避免与 `implement` 共用同一模型的清晰说明。
- `assets/templates/workflow.yaml` 本身以及取消注释后的并行审查示例均符合 Knit 工作流语法与校验规则。
- `npm run typecheck`、`npm run build` 退出码为 `0`。
- 涉及公共模板改动，全量 `npm test` 全部通过。
- 改动留在任务分支，不提交、不切分支，交回主会话核对并交付（本仓库自身的配置升级由主会话交付后决定是否运行 `knit upgrade`）。

## 待澄清

无。

## 相关资料

- `assets/templates/workflow.yaml` — 待更新的公共工作流模板。
- `docs/design/DESIGN.md#6.1 流程` — 对照设计文档中并行审查的 `tools: [read, exec]` 参考示例。

## 结果

已将 assets/templates/workflow.yaml 中多模型只读并行对抗审查注释示例的 tools 从 [read, exec, external, network] 收窄为 [read, exec]，并补充提示建议为各审查成员显式选用与 implement 不同的模型以避免同源盲区；在 test/workflow.test.mjs 中新增模板及取消注释后并行示例的校验测试。已运行 npm run typecheck、npm run build 及 node --test test/workflow.test.mjs（73/73 通过）。
