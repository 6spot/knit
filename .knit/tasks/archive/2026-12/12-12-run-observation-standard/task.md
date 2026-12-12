---
id: k-93c563a8f0b2
title: 将执行用量、活动观察与中途提醒约定整理为按需规范
status: delivered
stage: null
workflow: feature
verification: self
parent: null
dependsOn: []
priority: P2
createdAt: 2026-12-12T08:16:28.790Z
---

## 目标与范围

把已交付的执行用量、活动观察与中途提醒约定整理为本项目的一份按需领域规范，由主会话维护。用量核对涵盖本轮所有尝试，进展判断只用当前尝试的可靠来源。明确活动证据的用途、工具授权的边界以及提醒失败时原有结算流程的责任。时间阈值和格式继续由设计文档维护。本次只交付规范正文，不调整路径保护机制、工作流或运行逻辑。

## 完成条件

- `knit standards list` 将该文件列为「按需引用」。
- 在隔离项目构造实现和审查交接，确认两环节未点名时均不注入，列入「相关资料」时各注入一次。
- 核对三项约定并运行 `node --test test/standards.test.mjs test/handoff.test.mjs`，无失败。按用户要求在本地提交规范并归档，随后另行全局安装。

## 待澄清

无。

## 相关资料

- `.knit/standards/run-observation.md` — 核对本次交付的领域规范。
- `docs/design/DESIGN.md` — 对照用量的归属、去重与等待期间的中途提醒。
- `docs/AGENT-INTEGRATION.md` — 核对执行者接入时的观察和授权边界。

## 结果

新增 stages: [] 的项目按需规范，覆盖各次尝试的用量归属与去重、活动证据与工具授权隔离、中途提醒与结算互不干扰。knit standards list 显示「按需引用」。隔离交接验证中，implement 与 review 未点名均注入 0 次，点名均注入 1 次。node --test test/standards.test.mjs test/handoff.test.mjs 共 29 项，29 通过、0 失败、0 跳过。仅新增项目规范，未更改模板、权限和运行逻辑。
