---
id: k-6e69240fc5af
title: 同步更新项目文档至最新实现
status: delivered
stage: null
workflow: feature
verification: self
parent: null
dependsOn: []
priority: P2
createdAt: 2026-12-05T06:29:43.446Z
---

## 目标与范围

将项目文档同步更新至当前最新架构与实现（多工种 `stages` + `workflows`、内置规范自动发现与 `engineering.md`、`run start` 默认连续推进与 `--step`、门禁削弱提示与审查 `## Attention`、只读命令 `--json` 与取消预览、`scripts/eval/` 盲测脚手架），不保留历史兼容和旧记录兼容措辞。

范围包括 6 份文档：
- `README.md`
- `AGENTS.md`
- `docs/README.md`
- `docs/design/DESIGN.md`
- `docs/AGENT-INTEGRATION.md`
- `docs/VALIDATION.md`

不改动源码、公共模板（`assets/templates/`）、内置规范（`assets/standards/`）和 `docs/research/REX-PANE.md`。

## 完成条件

### Requirement: 文档与现行实现一致且无历史兼容残留
#### Scenario: 核对 6 份文档的命令、目录、架构与校验记录
- WHEN 逐项检查 `README.md`、`AGENTS.md`、`docs/README.md`、`docs/design/DESIGN.md`、`docs/AGENT-INTEGRATION.md`、`docs/VALIDATION.md`
- THEN 各文件描述的内置规范数量与发现机制、多工种流程、连续推进与 `--step`、`--json` 与取消预览、仓库目录结构和验证记录均与当前代码一致，且已清理四处“旧记录 / 已有任务缺少字段”等历史兼容措辞

### Requirement: 文档链接、格式与打包检查通过
#### Scenario: 校验差异、锚点与打包清单
- WHEN 运行 `git diff --check`、搜索旧说法残留以及 `npm run pack:check`
- THEN 全部通过，无损坏链接、残留旧词或打包异常

## 待澄清

## 相关资料

- `README.md` — 仓库首页、快速上手、命令一览与目录结构
- `AGENTS.md` — 工程协作规范与源码入口
- `docs/README.md` — 文档索引
- `docs/design/DESIGN.md` — 现行设计正文
- `docs/AGENT-INTEGRATION.md` — 宿主与执行者接入规范
- `docs/VALIDATION.md` — 平台与真实模型验证记录
- `scripts/eval/README.md` — 内置规范盲测脚手架说明

## 结果

已同步更新 README.md、AGENTS.md、docs/README.md、docs/design/DESIGN.md、docs/AGENT-INTEGRATION.md 与 docs/VALIDATION.md 至当前最新实现，覆盖多工种配置、内置规范自动发现与工程规范、默认连续推进与 --step、--json 与取消预览、门禁削弱提示、盲测脚手架入口及 2026-12-05 真实 Pi 盲测记录，并清理 DESIGN.md 中四处历史兼容措辞。验证：git diff --check 通过、旧说法检索为空、全部相对路径与锚点链接校验通过、npm run pack:check 全部通过（86 文件 clean）。
