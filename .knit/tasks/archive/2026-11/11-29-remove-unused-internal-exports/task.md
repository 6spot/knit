---
id: k-91ad93391177
title: 清理未使用的进程查询函数和报告类型常量
status: cancelled
stage: null
verification: self
parent: k-ea7306655532
dependsOn: []
priority: P3
createdAt: 2026-11-29T12:36:39.245Z
---

## 目标与范围

清理两个只有定义的内部导出，让维护者能直接看到取消运行及报告类型校验各自真正使用的入口。评估时仓库源码和测试中对 `workerProcesses` 和 `REPORT_SCALAR_TYPES` 的搜索仅命中各自定义。后者的四种标量也已经在报告字段 schema 中声明。

删除前核实源码、桥接模板、测试和包入口的引用。范围是上述两个符号及删除所直接产生的闲置声明。

## 完成条件

### Requirement: 移除两处未使用的导出

#### Scenario: 核实调用方并清理声明

- WHEN 对源码、模板、测试和包入口完成引用检查并清理两个符号
- THEN 实现中去掉两处闲置定义，仍被取消运行或报告校验使用的函数和类型均有对应调用或定义。

#### Scenario: 验证取消运行和报告字段解析

- WHEN 执行类型检查、构建以及运行控制和工作流报告的相关测试
- THEN 检查通过，取消运行的进程识别和受支持的报告字段类型仍通过原有用例。

## 待澄清

## 相关资料

- `src/application/run-control.ts`、`src/contracts/workflow.ts` 和 `package.json`。
- `test/run-control.test.mjs`、`test/workflow.test.mjs` 和 `test/report.test.mjs`。

## 结果

已取消：改动极小，已由主会话直接清理 workerProcesses、REPORT_SCALAR_TYPES 及同类零调用导出 PI_ADAPTER_VERSION、workflowStageDisplayName 并完成验证
