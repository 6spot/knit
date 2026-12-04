---
id: k-0be4c27f5682
title: Pi 后台执行者继承宿主的 PI_TELEMETRY
status: delivered
stage: null
verification: self
parent: k-2a89818c91ec
dependsOn:
  - k-e1930aa96532
priority: P2
createdAt: 2026-12-04T03:21:09.304Z
---

## 目标与范围

Pi 1.8.0 与 Antigravity 1.5.22 真实模型复验（k-e1930aa96532）中，Pi 后台 RPC 运行 `r-3c915de969c1` 查询宿主预置的 `OSC7577_TOKEN`、`PI_TELEMETRY`，原生工具回执依次为 `false / true`。用户已确认实施修复。启动 Pi 执行者时移除父环境带入的两个键，覆盖后台 RPC 与 Rex 窗格。沿用已有环境清理逻辑，保持已移除的 `PI_TELEMETRY=0` 配置不再由 Knit 注入。

## 完成条件

- 在父进程预置两个无敏感内容的样本键，从后台 RPC 执行者环境和 Rex 窗格启动命令分别验证，子进程对两个键的存在性检查都返回 `false`。
- 父环境原本缺少两个键时，两条路径均可正常构造，子进程中两个键仍然缺失。用本地回归测试覆盖本次实测暴露的预置场景，记录验证结果。

## 待澄清

无。

## 相关资料

- `.knit/tasks/archive/2026-12/12-03-live-validation-pi-1-8-agy-1-5-22/evidence.md` — 复核后台 RPC 和 Rex 窗格的真实工具回执。
- `src/infrastructure/process.ts` — 核对执行者从宿主继承的环境。
- `src/adapters/pi/runtime.ts` — 核对后台执行者环境与 Rex 窗格启动命令。
- `test/pi-runtime.test.mjs` — 扩充现有隔离用例，覆盖父环境预置与缺失时的行为。

## 结果

Pi 后台 RPC 与 Rex 窗格共用的环境清理清单已加入 PI_TELEMETRY。后台创建的子进程环境移除此键，Rex 启动命令通过 /usr/bin/env -u 移除它。主会话核对了两条实际派发入口、测试差异和执行者原始输出，并在验收文档及索引补上本地修复结果，保留 edde044 安装版的历史实测记录。

回归测试使用本地 Node 子进程，按 OSC7577_TOKEN、PI_TELEMETRY 的顺序检查键是否存在。修复前父环境预置两键时，后台 RPC 实际返回 [false,true]。修复后，父环境预置或缺少两键时，后台 RPC 与 Rex 窗格启动命令四种组合均返回 [false,false]。

类型检查、构建、git diff --check 和验收索引锚点核对通过。定向测试 30/30 通过。普通终端（GNU Screen）和 Rex 各跑一次 npm test，每次 728 项、718 通过、10 跳过、0 失败、退出码 0。两端的跳过项均为 3 项需要 Pi 1.7.0 和 7 项需要另一可写文件系统。原始测试、终端标记和退出码保存在 /tmp/knit-12-04-pi-env.7Z8dVWAY/。本次验证在任务工作树使用本地程序完成；全局安装仍为 edde044，修复后的安装版与真实模型尚待复验。
