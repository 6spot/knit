# 代码瘦身、去硬编码与核心链路性能优化设计

本设计汇总全仓审计（`src/` 与 `scripts/`，约 12,500 行）后确认落地的三批重构方案，遵循不保留老项目历史兼容、以现行实现为唯一真相的原则。三批按依赖顺序串行交付，避免 Worktree 合并冲突。

## 批次 A

目标：消除脚本与跨模块硬编码漂移、删除生产零引用死代码、收口多处复制的基础工具与模板骨架。**不触及** `src/adapters/pi/bridge.ts`、`src/contracts/workflow.ts`、`src/domain/workflow.ts`、`src/domain/progress.ts`、`src/application/run-*` 与 `src/application/delivery.ts`。

1. **发布与评估脚本修正**
   - `scripts/pack-check.mjs`：
     - L14：`npm pack --dry-run --json` 改为带 `--ignore-scripts`，避免 `npm run pack:check` 触发两次全量 `build`。
     - L34-38：动态扫描 `assets/standards/*.md`（断言非空）替代硬编码 4 份清单（补齐 `engineering.md`）；核心模板复用 `CORE_TEMPLATES` 与 `bootstrap-standards.md`（或扫描 `assets/templates/`），消除漏检。
     - L52、L57-69：清理早已删除的历史路径 `assets/templates/standards/` 与 9 个旧根文档名（保留当前真实存在的根文件与有效前缀）。
     - L89：用 `fileURLToPath` 替代 `.pathname`。
   - `scripts/eval/run.mjs` & `report.mjs`：
     - `run.mjs:127-129` 补传 `AgentLaunch` 必填字段 `root: cwd`，`run.mjs:113` 按契约传参调用 `checkDispatch`。
     - `report.mjs:27` 改为 `100 * (full.passRate - group.passRate)`。
2. **死代码与零引用导出清理**
   - `src/infrastructure/paths.ts:12-42`：删除生产零引用的 `normalizeRoot`、`canonicalPath`、`samePath`、`hashKey` 及对应未用 import，同步清理 `test/infrastructure.test.mjs` 对应断言。
   - `src/adapters/antigravity/broker.ts:22`：删除死导出 `export { shellQuote }`。
   - `src/adapters/pi/native-file.ts:52-54`：删除空壳 `async checkNativeSessionFile`（测试改调 `inspectNativeSessionFile`）。
   - `src/adapters/pi/connection.ts:10`：删除迁移重导出 `signalProcessGroup` / `SignalFunction`（测试改直接从 `infrastructure/process.js` 导入）；收回仅本文件使用的 `isResponse` 导出。
   - `src/adapters/pi/runtime.ts:46-47`：修正挂在 `env` 字段上的错位注释；提取 `piIsolatedOverrides` 供 `isolatedEnv` 与 `interactivePiCommand` 共享；收回仅本文件使用的 `PiCapabilitySwitches` / `capabilitySwitches` 导出。
   - `src/adapters/pi/execution.ts:36-48` & `pane-worker.ts:42-45`：收拢 `systemFile`/`appendSystemPrompt` 与 `provider/model` 切分重复，去掉 `pane-worker.ts` 重复的 `verifiedPiResumeId` 调用与冗余可选链。
   - `src/adapters/antigravity/protocol.ts:6-7`：收回无外部引用的 `WAITING` / `BLOCKED` 导出。
   - `src/application/project-config.ts:121`：移除 `STANDARDS_DIR` 转导（`workspace.ts` 直接从 `domain/standards.js` 导入）。
   - `src/infrastructure/fs.ts:13`：移除从未使用的 `"io_error"` 错误码；给 `removeCopy` 补 `stats.isDirectory()` 守卫。
3. **跨模块公共常量与基础工具收口**
   - `src/contracts/primitives.ts`：补充共享纯函数 `isRecord`、`parseJson`、`errorText`（替代散落在 `domain/`、`application/`、`adapters/` 的 10+ 处重复实现）。
   - `src/contracts/task.ts`：补充预编译 `TASK_ID_REGEX`、`RUN_ID_PATTERN`、`CONFIG_PATH`、`RUNTIME_DIR`、`KNIT_TASK_TRAILER`，让 `domain/report.ts:66-71`、`application/workspace.ts:227`、`application/init.ts` 等共享同一套路径常量（避免受保护路径提示词与实际校验漂移）。
   - `src/contracts/host.ts`：在 `HOST_SPECS` 中声明各宿主的 `dispatchMode`（`"tools" | "external" | "native"`）与显示名，驱动 `src/application/session-context.ts:160-163` 与 `src/application/init.ts:127`，消除手写宿主判断与提示文案。
   - `src/adapters/antigravity/isolation.ts`：导出 `MIN_AGY_VERSION`（及展示字符串）与 `AGY_HOME_DIR`，供 `src/cli/project.ts:285` 与 `src/adapters/antigravity/execution.ts` 复用；`handoffReadPaths` 复用 `RUNS_DIR` / `TASKS_DIR`。
   - `src/domain/markdown.ts`：接收原位于 `task.ts:216-230` 的通用 `headingsOf`（及按二级标题切片辅助函数），解除 `pitfalls.ts`、`task-requirements.ts` 对 `task.ts` 的反向依赖；`pitfalls.ts:1,6` 直接复用 `WORKFLOW_STAGE_ID_REGEX`。
   - `src/domain/task-requirements.ts`：合并 `looksRequirement` / `looksScenario` 对称分支；用计数替代无谓数组 `validScenarios`；删除过时的手动稳定排序包装。
   - `src/domain/standards.ts` 与 `src/domain/report.ts`：共享非空字符串数组判定。
4. **应用层与 CLI 重复骨架收口**
   - `src/application/init.ts` 与 `src/application/upgrade.ts`：抽共享模板规划/比对/写入与钩子组检测辅助；为 `createTask` 增加可选 `requirement?: string`，消除 `createStandardsTask` 先写空文件再读回切分重写的双写。
   - `src/application/host-command.ts:119-126`：合并 `knit run` 的双次 `knitArguments` 解析，抽 `stripQuotes` 替代 4 处重复正则替换。
   - `src/cli/shared.ts`：抽 `withDirOption(cmd)` 消除 20 处重复 `--dir` 选项定义；抽正整数参数校验供 `task.ts:200` 与 `run.ts:116` 共用；抽 `MIN_NODE_MAJOR = 24` 供 `knit.ts:18` 与 `project.ts:241` 共用；`cli/task.ts:219` 不再硬编码 `"feature"` 兜底（无 workflow 定义时对齐 `task list` 行为或由单一常量驱动）。

## 批次 B

目标：拆分体量最大的 `src/adapters/pi/bridge.ts`（848 行），精简 `src/contracts/workflow.ts` 与 `src/domain/workflow.ts`（746 行），让 `workflow validate --env` 复用统一执行器解析。依赖批次 A 先行合并。

1. **拆分与加固 `src/adapters/pi/bridge.ts`**
   - 保持对外导出签名与行为完全不变，按边界拆分为入口编排 `bridge.ts` 与 3 个内聚内部模块（如 `bridge-tools.ts`、`bridge-context.ts`、`bridge-monitor.ts`）。
   - L262/263/294 改为引用 `[...TASK_VERIFICATIONS]`、`[...TASK_PRIORITIES]`、`[...THINKING_LEVELS]`；复用 `STANDARDS_DIR`、`sha256Text`、共享的 `RunAction` 与 `RUN_ID_PATTERN`。
   - 抽统一派发回执解析 `parseDispatchReceipt`，消除 L239/408/686/713/750 的多处正则/字符串抓取重复；统一 `optArg` 消除 `single()` 的空串割裂。
   - 为 `refreshStatus`（L211）中的 `findTask` 补齐 `try/catch`，防止定时刷新因磁盘瞬时错误抛出未捕获异常。
2. **精简 `src/contracts/workflow.ts` 与 `src/domain/workflow.ts`**
   - `contracts/workflow.ts`：`TOOL_CAPABILITIES` 作为唯一事实源并用 `oneOf(TOOL_CAPABILITIES)` 生成 schema，`domain/workflow.ts:696-698` 报错文案从 `TOOL_CAPABILITIES` 拼接；收敛仅文件内使用的 9 个多余导出；`WorkflowIssue` / `WorkflowValidation` 改为纯 TypeScript interface（或保持单测兼容的前提下精简）。
   - `domain/workflow.ts`：删除不可达的 `unsupported_version` 死分支（L623、L676-677）；统一由 `validateAgentTarget` 作为 `model`/`thinking` 值校验与报错文案唯一出口（消除 schema 与业务双轨校验和字符串去重）；`cyclicStageIds` 在 `unlimited.size === 0` 时直接早退并去掉死参数 `only?` 与冗余 `known` 集合；保留 Phase 1 `stageExecutorIssues` 并行校验以确保 `tools: [write, invalid]` 同时报两条错误。
3. **统一执行器目标解析与 `workflow validate --env`**
   - 从 `src/application/run-prepare.ts:258-271` 提取共享的执行器解析函数，供 `prepareRun` 与 `src/cli/project.ts:257-294`（`reportEnvironment`）共用。
   - `src/cli/project.ts:272-274` 改走 `builtinAgents.pi.checkDispatch`（与 Antigravity 路径对称），消除 CLI 层手工绕过适配器的 `findExecutable(piCommand())` 检查。

## 批次 C

目标：针对高风险核心链路（状态推进、进程控制、结算、交付）解除循环依赖、消除多余 IO 与子进程、清理历史兼容残留，按 `AGENTS.md` 规范独立成任务并走 `independent` 审查。依赖批次 B 先行合并。

1. **解除 `src/application/run-*` 的 5 组运行时循环导入 + 集中运行目录文件名常量**
   - 移除 `run-prepare.ts:30` 的 `RUNS_DIR` 重导出，所有调用方（含测试）直接从 `contracts/task.ts` 导入。
   - 抽出叶子模块（如 `src/application/run-files.ts` / `src/application/run-lock.ts`）集中承载运行目录产物文件名常量（`worker.json`、`pane.json`、`worker.log`、`report.md`、`before.json`、`after.json`、`message.md`、`system.md`、`resume-id.txt`、`resume-message.md`、`standards.sha256`、`coordinator.json`）、`withTaskRunLock`、`readRound/writeRound/currentRound/liveCoordinator` 及 `worker.log` 读写，使 `run-prepare`、`run-control`、`run-coordinator`、`run-execute`、`run-finish` 之间不再存在任何运行时循环依赖。
   - 消除 `run-execute.ts:71` 对 `"agy-cleanup-error"` 的跨层硬编码：由 `AgentRegistration`（`src/contracts/agent.ts`）或 `cleanRun` 协议声明/清理适配器临时文件。
   - 复用共享的 `unfinishedRunRefusal`、`coordinatorWriteRefusal` 与 `readTask`（替代 `run-control.ts:232-237` 重复的 `readRunTask`）；将 `delivery.ts:199` 的 `insideGit` 下沉供 `run-prepare.ts:84` 共用。
2. **核心链路 IO 与子进程优化**
   - `withTaskWriteLock`（`run-control.ts:345-356`）：持锁后只读一次 `readTask(root, id)`，完成 `coordinatorWriteRefusal` 后将 `LoadedTask` 透传给 `action(task)`，消除 `readyTask` / `closeTask` / `cancelTask` / `deliverTask` 每次写操作多做的一次全目录扫描与哈希。
   - `waitRun`（`run-control.ts:121-122`）：按最近一次 `record.runs.at(-1)?.id` 缓存 `currentRound` 探测结果，消除 `--step` 无协调器模式下每次轮询 `O(runs)` 次无效 `ENOENT` 读取。
   - `cancelRun`（`run-control.ts:210-225`）：首次进程存活性探测直接复用已抓取的 `processTable()`，消除 `2N` 次多余 `ps`；在 `cancelRun`、`run-execute.ts:42`、`run-finish.ts:43,95` 查询运行中任务时统一传 `{ includeWorktrees: false }`；统一或移除生产零调用的 `stopRunProcesses`（L290-295）。
   - `delivery.ts`（L92、L114-119、L359-361）：用返回路径集合的批量 `ignoredPaths(root, paths)` 合并两次 `git check-ignore` 并消除 `mergeOverlap` 的逐文件子进程循环；L92 直接复用 `projectCheckout(root).branch`。
   - `run-prepare.ts` 多依赖查询与 `task-store.ts:188`、`runtime-cleanup.ts:42,79`：循环外缓存 `rootCommonDir`、`activeDirs` 与 `refs/heads/knit/` 列表，减少重复扫描与 `git` 调用。
3. **清理历史兼容与状态推进死代码**
   - 清理 `worktreeEnabled` 缺失时的旧记录兼容分支（`run-prepare.ts:159` 去掉 `record.runs.length > 0 ||`，并在 `worktree.ts` 抽共享 `existingTaskWorktree` 按 `record?.worktreeEnabled === true` 判定，统一替换 `delivery.ts:206`、`task-lifecycle.ts:119`、`run-prepare.ts:298`、`task-store.ts:228`、`session-context.ts:64,67,112`，同步补全手造夹具中的 `worktreeEnabled`）。
   - 清理 `src/domain/progress.ts:22-31,116-117`：删除生产零引用的 `countedRuns`、`resumableRun` 及 `sessionStage` 与 `nextStep` 重复的运行中判定（同步更新 `test/progress.test.mjs`）。
   - 收敛 `src/infrastructure/process.ts:37-39` 退化为 `===` 的 `sameProcessStart`（`run-control.ts:327` 统一收口到 `registeredPid`）。
4. **核实并收口 Antigravity 窗格环境变量清理**
   - 核对 `src/adapters/antigravity/execution.ts:258`（窗格模式直接透传 `process.env` 未经 `executorEnv()`）与 `broker.ts:181-183` 的环境清理一致性，确保窗格模式不会向 Antigravity 执行者泄漏宿主的 `MAIN_SESSION_KEYS`（如 `PI_TELEMETRY`、`OSC7577_TOKEN` 等），同时不破坏 `test/antigravity.test.mjs` 的既有隔离契约。

## 后续复核的合理边界

以下模块在本次三批重构中保持不动，三批全部交付后再在独立调研任务「梳理并复核代码中的运行期安全与平台边界（`k-40537c4607ec`）」中与用户逐项梳理确认：
- `src/infrastructure/fs.ts` 的 `atomicWrite` / `moveDirectory` 跨文件系统移动与崩溃回滚。
- `src/infrastructure/process.ts` 的沙箱禁 `/bin/ps` 时 `pidAlive` 回退、进程组信号与 SQLite 锁 inode 复核。
- `src/adapters/antigravity/isolation.ts` 的沙箱规则与悬空符号链接预检。
- `src/application/run-usage.ts:36-39` 的 Antigravity 窗格续聊时间戳过滤。
- `src/application/task-store.ts:308-309` 的 APFS 大小写折叠复检与 `src/cli/knit.ts:29-43` 的免加载 commander 快路径。
