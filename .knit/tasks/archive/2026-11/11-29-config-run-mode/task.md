---
id: k-7ca9e01270b3
title: 在项目配置中支持设置派发执行模式（auto 与 background）
status: delivered
stage: null
verification: self
parent: null
dependsOn:
  - k-444fc00dd98f
priority: P2
createdAt: 2026-11-29T13:41:32.879Z
---

## 目标与范围

在项目配置 `.knit/config.json` 中支持配置执行者的运行模式，允许项目显式选择始终后台执行（即使身处 Rex 终端也不打开浮动窗格），或沿用默认自动模式。

改动范围与思路：

- **项目配置契约与校验（`src/application/project-config.ts`）**：
  - 在 `ConfigFileSchema` 与 `ProjectConfig` 中增加可选字段 `run.mode`，允许值为 `"auto"` | `"background"`，省略时缺省视为 `"auto"`。
  - 传入其他非法值时，沿用既有严格校验策略，在 `loadConfig`（以及 `knit run start`、`knit workflow validate --env`、`knit deliver`）中指出 `.knit/config.json` 的字段错误并拒绝执行。
  - 默认初始化生成的 `.knit/config.json` 模板不强写该字段（与 `worktree.autoMerge` 约定一致，由需要的项目按需配置）。
- **执行者启动判定（`src/cli/run.ts`）**：
  - 在 `knit run worker` 读取 `loadConfig(root)`（配置损坏时报错退出）；仅当生效模式为 `"auto"` 且存在 `REX_BLOCK` 时创建 `RexPaneHost`，当配置为 `"background"` 时始终传 `paneHost: null`，即使在 Rex 终端里也不打开浮动窗格、不调用 `rex`。
  - 依赖 `适配新版 Rex 仅提供 REX_BLOCK 的窗格派发（k-444fc00dd98f）` 先完成，避免与同一处 `paneHost` 判定改动冲突。
- **测试与文档**：
  - 在配置与窗格相关测试中补齐：`run.mode` 省略与 `"auto"` 在 Rex 环境中走浮动窗格、`"background"` 在 Rex 环境中跳过 Rex 直接后台执行、非法 `run.mode` 被 `loadConfig` 和 `knit run start` 拒绝。
  - 同步更新 `docs/design/DESIGN.md` 中 `.knit/config.json` 与第 7.2 节 Rex 窗格的说明。

范围外：不提供强制 `rex` 档位（用户已明确决定只保留 `auto` 和 `background`）；不包含环境变量覆盖或全局安装 `npm run pack:install`。

## 完成条件

### Requirement: `.knit/config.json` 的 `run.mode` 控制是否启用 Rex 窗格

#### Scenario: 配置校验覆盖缺省、合法值与非法值

- GIVEN 临时项目的 `.knit/config.json` 省略 `run.mode`、配置为 `"auto"`、配置为 `"background"`，或配置为非法值（如 `"rex"`、空字符串或非字符串）
- WHEN 调用 `loadConfig`、运行 `knit workflow validate --env` 或 `knit run start`
- THEN 省略与两种合法值均校验通过；非法值被明确拒绝并指出 `.knit/config.json` 的字段问题。

#### Scenario: `background` 模式在 Rex 环境中跳过浮动窗格，`auto` 保持默认行为

- GIVEN 运行环境中已设置 `REX_BLOCK` 且可用假 `rex`
- WHEN 分别在 `run.mode` 为 `"background"` 和 `"auto"`（或省略）的情况下派发执行者
- THEN `"background"` 模式下直接走后台执行，不调用 `rex` 也不产生 `pane.json`；`"auto"`（或省略）模式下照常通过 `RexPaneHost` 打开并管理浮动窗格。

#### Scenario: 类型检查、构建、测试与设计文档核对通过

- WHEN 运行 `npm run typecheck`、`npm run build` 及受影响测试（含 `test/run-pane.test.mjs`、`test/run-prepare.test.mjs` 与配置校验测试）
- THEN 全部通过，且 `docs/design/DESIGN.md` 已同步记录 `run.mode` 的字段名、取值、默认值与触发效果。

## 待澄清

## 相关资料

- `src/application/project-config.ts`、`src/cli/run.ts`
- `test/run-pane.test.mjs`、`test/run-prepare.test.mjs`
- `docs/design/DESIGN.md`（`.knit/config.json` 与 §7.2）

## 结果

项目配置允许 run.mode 为 auto 或 background。省略及显式 auto 在 Rex 中走窗格；background 走后台 RPC、零 Rex 调用且无 pane.json。配置错误时启动、worker、workflow validate --env 和 deliver 按字段报错。类型检查、构建、定向测试 143/143 及差异检查通过。两次全量运行各 682/689 通过、0 失败，跳过的 7 个跨文件系统用例另在独立卷实测 7/7。设计说明已同步。
