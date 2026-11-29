---
id: k-33133c358e51
title: 将 Pi 项目桥接收进安装包并改为薄转发壳
status: delivered
stage: null
verification: self
parent: k-2a390dcd0ddb
dependsOn:
  - k-52550d8dd175
priority: P1
createdAt: 2026-11-29T13:59:29.057Z
---

## 目标与范围

将 Pi 桥接扩展的完整实现从模板副本收进 Knit 安装包，使项目里的 `.pi/extensions/knit.ts` 缩减为十几行薄转发壳。与 Antigravity、WorkBuddy、Qoder 的薄壳架构对齐后，用户升级全局安装的 `knit` 包时，所有已接入项目里的 Pi 桥接逻辑立即自动同步到最新版，不再需要逐个项目手动刷新 ~700 行的代码副本。

改动范围与思路：

- **桥接正文迁入源码并随包编译（`src/adapters/pi/bridge.ts`）**：
  - 将原 `assets/templates/pi/extensions/knit.ts` 中的工具注册、上下文注入与缓存、命令钩子、通知投递、状态栏等完整逻辑迁入 `src/adapters/pi/bridge.ts`（编译产物为 `dist/adapters/pi/bridge.js`）。
  - 入口函数显式接收项目根目录参数（例如 `registerPiBridge(pi, root)`），因为运行中的 `bridge.js` 位于全局安装包目录，不再通过自身 `import.meta.url` 反推项目根。
  - 原 `canSkipHostCommand` 等可直接复用 `src/application/host-command.ts`（不再被迫双份维护并靠注释约定保持一致）。
- **薄转发壳模板（`assets/templates/pi/extensions/knit.ts`）**：
  - Pi 1.7.0 已核实原生支持 `async` 扩展工厂函数（`ExtensionFactory = (pi) => void | Promise<void>`）。
  - 保持“只 import Node 内置模块、擦除类型后可直接运行、通过 `tsconfig.templates.json` 校验”的约束。
  - 开头若 `process.env.KNIT_PI_EXECUTOR === "1"` 立即返回，零额外加载开销。
  - 计算项目根目录 `ROOT`（`.pi/extensions/knit.ts` 往上三级），定位当前 `PATH` 上 `knit` 所属安装包的 `dist/adapters/pi/bridge.js` 并动态 `import()` 后调用 `registerPiBridge(pi, ROOT)`：
    - 优先零子进程解析：按 `PATH` 找到 `knit` 可执行文件并 `realpathSync`，若其相对路径同包内存在 `../adapters/pi/bridge.js` 直接加载；
    - 包装脚本回退（例如测试夹具 `test/helpers/bridge.mjs` 的 `#!/bin/sh` 封装或 Windows `.cmd` 垫片）：当 `realpath` 指向包装脚本而非 `dist/cli/knit.js` 时，通过极轻量的 CLI 路径查询（例如 `knit` 内部快速输出包内桥接路径，跳过 `commander` 与业务模块）或环境变量解析出 `bridge.js` 路径并加载；
    - 若找不到 `knit` 或加载失败，给出清晰的降级/报错信息而不静默崩溃。
- **打包检查、测试与文档**：
  - 在 `scripts/pack-check.mjs` 中将 `dist/adapters/pi/bridge.js` 加入必含产物校验。
  - 更新 `test/helpers/bridge.mjs`、`test/bridge.test.mjs`、`test/bridge-run.test.mjs`、`test/host-hook.test.mjs`：验证薄壳从生成项目正确加载当前包内 `bridge.js`、测试中 `KNIT_PI_EXECUTOR=1` 零加载返回、包内逻辑升级后薄壳无需重写即生效、以及 `tsconfig.templates.json` 校验通过。
  - 同步更新 `docs/design/DESIGN.md`（§9、§10）与 `docs/AGENT-INTEGRATION.md` 中对 Pi 桥接与升级流程的说明。

范围外：不在此任务中更改 `knit upgrade` 命令逻辑（归 `k-3d44d7859c03`）；不修改本仓库已生成的 `.pi/extensions/knit.ts` 副本或执行全局 `npm run pack:install`。

## 完成条件

### Requirement: `.pi/extensions/knit.ts` 作为薄壳动态加载安装包内 Pi 桥接实现

#### Scenario: 薄壳正常加载包内桥接并保留全部工具、钩子与上下文行为

- GIVEN 一个通过 `knit init --pi` 生成薄壳 `.pi/extensions/knit.ts` 的临时项目
- WHEN 加载该扩展并运行既有 Pi 桥接全部场景（`knit_task`、`knit_run`、`knit_deliver`、上下文注入与缓存、唤醒通知、状态栏、Bash 命令拦截与改写、执行者环境 `KNIT_PI_EXECUTOR=1` 跳过）
- THEN 薄壳模板通过 `tsconfig.templates.json` 类型检查，成功加载并调用包内 `dist/adapters/pi/bridge.js` 传入正确的项目根目录，所有既有行为与回归测试全部通过。

#### Scenario: 包内桥接路径解析同时覆盖符号链接安装与包装脚本

- GIVEN `PATH` 上的 `knit` 为指向 `dist/cli/knit.js` 的符号链接（类全局 `npm install -g`）或包装脚本（类测试夹具/Windows 垫片）
- WHEN 加载项目中的薄壳 `.pi/extensions/knit.ts`
- THEN 两种方式都能定位并加载正确的 `dist/adapters/pi/bridge.js`；当 `PATH` 上缺少 `knit` 时给出可读诊断。

#### Scenario: 构建、打包校验与全量回归测试通过

- WHEN 运行 `npm run typecheck`、`npm run build`、`npm run pack:check` 及全量 `npm test`（修改了公共模板与跨层结构）
- THEN 全部通过，`scripts/pack-check.mjs` 核验包含 `dist/adapters/pi/bridge.js`，且 `docs/design/DESIGN.md` 与 `docs/AGENT-INTEGRATION.md` 已同步更新。

## 待澄清

## 相关资料

- `assets/templates/pi/extensions/knit.ts`、`tsconfig.templates.json`、`scripts/pack-check.mjs`
- `src/cli/knit.ts`、`src/application/host-command.ts`、`src/contracts/host.ts`
- `test/helpers/bridge.mjs`、`test/bridge.test.mjs`、`test/bridge-run.test.mjs`、`test/host-hook.test.mjs`
- `docs/design/DESIGN.md`、`docs/AGENT-INTEGRATION.md`

## 结果

项目扩展已缩为 29 行，完整桥接随 Knit 安装包分发。复核了原实现迁移、打包清单、CLI 快速路径查询、文档和回归用例。主会话将真实 npm tarball 离线安装到临时目录，以该包的 knit init --pi 创建含空格路径的项目，并用 Pi 1.7.0 RPC 离线启动：npm 符号链接和 shell 包装脚本两种方式均注册 knit_task、knit_run、knit_deliver，KNIT_PI_EXECUTOR=1 时注册 0 个 Knit 工具。源码与模板类型检查、构建、pack:check 均通过；定向测试 71 项通过，全量 704 项中 697 通过、0 失败，7 项跨文件系统用例因缺少测试目录跳过。Windows .cmd 未做真机验收。
