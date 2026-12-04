---
id: k-0be4c27f5682
title: Pi 后台执行者继承宿主的 PI_TELEMETRY
status: draft
stage: null
verification: self
parent: null
dependsOn: []
priority: P2
createdAt: 2026-12-04T03:21:09.304Z
---

## 目标与范围

升级复验 k-e1930aa96532 中，父进程带有 `PI_TELEMETRY` 时，普通终端 Pi 后台 RPC 执行者仍能看到该键。运行 r-3c915de969c1 的原生工具回执按 `OSC7577_TOKEN`、`PI_TELEMETRY` 顺序为 `false / true`。`executorEnv()` 复制父环境，`MAIN_SESSION_KEYS` 仅列出前者。核对共享清理对后台与窗格两条启动路径的影响。

## 完成条件

- 在父进程预置两个无敏感内容的样本键，验证后台执行者的两个存在性检查均返回 `false`。
- 核对 Rex 启动命令对已存在的两个键的处理，覆盖父环境中原本缺少这些键的情况。

## 待澄清

无。

## 相关资料

`src/infrastructure/process.ts`、`src/adapters/pi/runtime.ts`、`test/pi-runtime.test.mjs`。[升级复验](../../../docs/VALIDATION.md#pi-180-与-antigravity-1522)
