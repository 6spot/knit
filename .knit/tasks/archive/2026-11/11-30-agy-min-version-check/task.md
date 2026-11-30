---
id: k-5f026dd926b7
title: 放宽 Antigravity CLI 版本预检为最低版本 1.5.13 及以上
status: delivered
stage: null
verification: independent
parent: null
dependsOn: []
priority: P1
createdAt: 2026-11-30T01:05:17.780Z
---

## 目标与范围

解除 `src/adapters/antigravity/isolation.ts` 对 `agy --version` 精确等于 `"1.5.13"` 的硬锁，改为最低语义化版本校验（`>= 1.5.13`），避免本机 `agy` 正常滚动升级（例如升级到 `1.5.18` 及以上）后派发与环境预检全部失效。

遵循“限制最低版本、不锁死单一版本，未来若上游出现重大变更导致运行或隔离失败时直接暴露报错便于发现与修改”的原则：

- **语义化最低版本校验（`src/adapters/antigravity/isolation.ts`）**：
  - 保留通过 `/usr/bin/sandbox-exec` 运行 `agy --version` 的预检（一并验证 `sandbox-exec` 可用与 `agy` 可启动）。
  - 从标准输出解析 `major.minor.patch` 数值三元组（支持如 `1.5.13`、`1.5.18`、`v1.6.0`、`1.10.0`、`1.5.18-beta.1` 等常见格式），按数值逐段与最低版本 `1.5.13` 比较（不能做字符串字典序比较）。
  - 区分三类失败并清晰报错：
    - `sandbox-exec` 或 `agy --version` 启动失败或退出码非 0 → 原样报出启动错误与 stderr/stdout；
    - 输出无法解析出合法版本号 → 明确指出无法识别 `agy --version` 输出并附原始文本；
    - 版本号低于 `1.5.13` → 明确拒绝并报告需要 `agy ≥ 1.5.13` 及当前检测到的版本。
  - 版本号 `>= 1.5.13` 时通过版本检查，照常执行后续全部既有隔离检查（`checkHook`、`checkCommands`、`checkExternal`），不放松任何沙箱与权限边界。
- **提示文案与文档更新**：
  - 更新 `src/cli/project.ts`（`workflow validate --env` 的修复提示）与 `docs/design/DESIGN.md` 第 7.4 节，将写死的 `agy 1.5.13` 改为 `agy ≥ 1.5.13`（仍可注明首版隔离基线验证于 `1.5.13`）。
- **测试覆盖（`test/antigravity.test.mjs`、`test/workflow-cli.test.mjs`）**：
  - 覆盖放行场景：`1.5.13`、`1.5.18`、`1.10.0`、`2.0.0`、`v1.5.18` 等均通过预检（验证数值比较而非字典序比较）。
  - 覆盖拒绝场景：`1.5.12`、`1.4.99`、`0.9.0`、无法解析的版本输出（如 `unknown`）、以及 `agy --version` 非零退出码，均返回清晰的拒绝信息。

范围外：不放松 `sandbox-exec`、钩子冲突、命令跟踪器或外部配置隔离检查；不修改历史归档研究文档中的实测版本号记录；不执行全局 `npm run pack:install`。

## 完成条件

### Requirement: Antigravity 预检使用最低语义化版本 `>= 1.5.13` 并保留全部隔离边界

#### Scenario: 等于或高于 1.5.13 的版本均通过版本检查

- GIVEN `sandbox-exec` 可用且 `agy --version` 分别返回 `1.5.13`、`1.5.18`、`1.10.0`、`2.0.0`（或带 `v` 前缀/预发布后缀的合法版本）
- WHEN 执行 `agyPreflight` 与 `knit workflow validate --env`
- THEN 版本检查全部放行，后续钩子、命令跟踪器与外部配置隔离预检照常运行。

#### Scenario: 低于 1.5.13、无法解析或启动失败时给出明确报错

- GIVEN `agy --version` 分别返回 `1.5.12`、`1.4.99`、`unknown` 或以非零退出码退出
- WHEN 执行 `agyPreflight` 与 `knit workflow validate --env`
- THEN 预检明确拒绝并准确说明原因（版本过低带当前版本、无法识别版本输出带原文，或启动失败原因）。

#### Scenario: 独立审查、全量测试与文档同步通过

- WHEN 运行 `npm run typecheck`、`npm run build` 及全量 `npm test`（涉及隔离预检链路），并在本机 `agy 1.5.18` 核验 `knit workflow validate --env` 通过，同时完成独立审查
- THEN 全部测试、校验与独立审查通过，且 `src/cli/project.ts` 与 `docs/design/DESIGN.md` 已同步更新为 `agy ≥ 1.5.13`。

## 待澄清

## 相关资料

- `src/adapters/antigravity/isolation.ts`、`src/cli/project.ts`
- `test/antigravity.test.mjs`、`test/workflow-cli.test.mjs`、`test/helpers/fake-agy.mjs`
- `docs/design/DESIGN.md`（§7.4）

## 结果

Antigravity 预检在原有 macOS sandbox-exec 中运行 agy --version，按主、次、补丁数值放行 ≥ 1.5.13，支持 v 前缀、预发布及构建后缀。过低时显示最低版本与当前版本，无法解析时显示原始 stdout，启动失败或非零退出时保留退出码或信号及可用的错误、stderr 和 stdout。通过版本检查后继续验证钩子、命令跟踪器及外部配置。CLI 修复提示、设计 §7.4 和两个测试文件已同步。实现 r-eb1524cd01c2 通过类型检查、构建、定向 87/87、跨卷全量 704/704（0 失败、0 跳过）。Antigravity 独立审查 r-79c4489bf8df 结论 pass，审查未改源码。审查环境禁止嵌套 sandbox-exec；主会话在完整补丁哈希一致的独立检出上复跑跨卷全量，704/704，0 失败、0 跳过。构建后的 CLI 对项目实际工作流，在真实 1.5.13 和 /opt/homebrew/bin/agy 1.5.18 下均输出 antigravity tools=[read, write, exec] 通过、派发环境就绪。宿主机还实测了三类错误诊断，以及 1.5.18 下钩子冲突、exec 缺 read、external 缺 network 的拒绝路径。本任务按正文交付源码。
