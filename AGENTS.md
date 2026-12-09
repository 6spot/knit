# Knit 工程协作规范

## 源码入口地图

- 命令入口：`src/cli/`（`task.ts`、`run.ts`、`project.ts`、`deliver.ts`）
- 应用编排：`src/application/`（[派发准备](src/application/run-prepare.ts)、[流程推进协调](src/application/run-coordinator.ts)、[执行过程](src/application/run-execute.ts)、[结果记录](src/application/run-finish.ts)、`handoff.ts`、`delivery.ts`、`task-store.ts`）
- 纯领域规则：`src/domain/`（[下一步判断](src/domain/progress.ts)、`workflow.ts`、`standards.ts`、`task.ts`、`task-requirements.ts`、`markdown.ts`、`report.ts`、`pitfalls.ts`）
- 契约与底层原语：`src/contracts/`（[执行者接口](src/contracts/agent.ts)、`primitives.ts`）、`src/infrastructure/`（`fs.ts`、`paths.ts`、`process.ts`）
- 执行者与宿主适配：`src/adapters/`（[注册表](src/adapters/agents.ts)、[Pi 桥接实现](src/adapters/pi/bridge.ts)、`antigravity/execution.ts`、[宿主模板](assets/templates/)）

## 工程与授权红线

- **新增功能先问必要性**：确认谁在什么场景下遇到什么缺口、现有组合能做到哪一步、不加的实际影响；理由笼统就举具体例子追问，现有办法够用就沿用。
- **提示优先于硬拦**：CLI 与宿主桥接优先提供清晰事实提示与审计留痕，避免易误拦、卡死流程的机械硬限制；硬性阻断只保留给不可逆破坏、数据损坏或权限与沙箱边界。
- **高风险与单独授权**：改到状态推进、改动对比、受保护路径、提交或授权核对时，单独建任务并要求独立审查。全局安装、调用真实模型与手工提交各自单独成任务，动手前须取得用户授权。
- **阻塞与故障处理**：遇到阻塞，把根因、证据和需用户决定的事项记入「待澄清」；Knit 自身故障阻碍推进时，主会话可用宿主工具直接修复并把修改与验证记回任务。

## 本仓库运维与验证

- **自举管理**：本仓库由全局 `knit` 管理，通过 `npm run pack:install` 更新安装版（升级后重启 Pi 生效）。模板位于 `assets/templates/`；入口或配置有变更时在主检出跑 `knit upgrade` 合并并保留本仓库定制（[仓库工作流](.knit/workflow.yaml)）；恢复出厂用 `knit init --force`（会覆盖定制流程与配置）。两者均先备份至 `.knit/.runtime/backups/<时间>/`。
- **分级验证（macOS）**：
  - 日常局部改动：`npm run typecheck`、`npm run lint`、`npm run build`、`node --test test/architecture.test.mjs` 及受影响测试文件（`node --test <file...>`）。
  - 改到跨层契约、共享底层、高风险核心链路（状态推进、快照保护、结算、交付）、测试夹具或公共模板时，补跑全量 `npm test`。
  - Rex 终端与普通终端各跑一次全量 `npm test` 仅用于涉及 Rex／终端环境隔离的改动或 `pack:install`／发版前验收。
- **规范与文档入口**：[开发规范](.knit/standards/development.md) · [避坑清单](.knit/standards/pitfalls.md) · [现行设计](docs/design/DESIGN.md) · [Agent 接入规范](docs/AGENT-INTEGRATION.md) · [验证记录](docs/VALIDATION.md) · [文档索引](docs/README.md)
