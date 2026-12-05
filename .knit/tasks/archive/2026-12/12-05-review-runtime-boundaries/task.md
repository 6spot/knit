---
id: k-40537c4607ec
title: 梳理并复核代码中的运行期安全与平台边界
status: delivered
stage: null
workflow: investigate
verification: self
parent: null
dependsOn: []
priority: P3
createdAt: 2026-12-05T07:29:10.788Z
---

## 目标与范围

在完成「代码瘦身、去硬编码与核心链路性能优化（`k-e5dc50fb3de0`）」三批重构之后，与用户逐项梳理、复核代码里一批“初看像冗余或旧兼容、实为运行期安全/平台/并发边界”的设计，明确每一项究竟是必须保留的不变量、可简化的过渡约束，还是值得在设计文档中写透的取舍。

本任务以只读调研和讨论定稿为主，不直接改代码；若讨论后有需要修改或简化的边界项，再单独拆任务落地。

待逐项复核的发现清单（共 9 项，按模块归类）：

1. **文件系统原子写与跨卷移动回滚（`src/infrastructure/fs.ts:70-150`）**
   - 现状：`atomicWrite` 逐段 `0700` 创建父目录 + `openSync("wx")` + `fsyncSync` + `fsyncDir`；`moveDirectory` 遇 `EXDEV` 跨文件系统时走“递归复制 → 删源 → 失败回滚补源”。
   - 待讨论：macOS 与跨卷 Worktree/归档下，每一步持久化和回滚复杂度是否都必要，是否需要保留全部 `fsync` 与回滚分支。
2. **沙箱禁 `/bin/ps` 时的进程存活回退与 SQLite 锁防 unlink 竞态（`src/infrastructure/process.ts:55-84, 219-263, 274-292`）**
   - 现状：`processIdentities === null` 或 `recorded.start === null` 时退回 `pidAlive`（应对 Antigravity macOS Seatbelt 沙箱禁止执行 setuid `/bin/ps`）；杀进程组跳过自身并兜底 BSD 僵尸进程 `EPERM`；`withFileLock` 取得 SQLite 锁后复核 `ino`/`dev` 防清理期间锁文件被替换。
   - 待讨论：在当前目标运行环境与并发模型下，这三类 OS 边界保护的必要性与简化空间。
3. **Antigravity 工具隔离沙箱与悬空符号链接预检（`src/adapters/antigravity/isolation.ts`）**
   - 现状：维护 `COMPAT_CUSTOMIZATION_DIRS`（`.agent` / `_agents` / `_agent`）、`TEXT_SOURCES` / `SOURCE_NAMES` 区分、`diskTarget`（与 `infrastructure/paths.ts:resolveWithMissingTail` 不同，需要追踪悬空软链目标以防别名绕过隔离钩子）、`preflightWorkspace` 的 Git tree 大小写与软链解析。
   - 待讨论：随着新版 `agy` 行为演进，哪些兼容目录/预检仍是硬防线，哪些可以收窄。
4. **Antigravity 窗格续聊时间戳过滤（`src/application/run-usage.ts:36-39`）**
   - 现状：注释中提到“旧运行”，但 `run-execute.ts:80` 仅对 `pi` 调用 `rememberUsageStart` 写 `usage-start.json`，Antigravity 原生窗格续聊实际仍依赖该时间戳过滤来切分本轮用量。
   - 待讨论：是否应统一让 Antigravity 窗格也走偏移量记录（或保留时间戳过滤并修正误导注释）。
5. **macOS APFS 大小写折叠重名复检（`src/application/task-store.ts:308-309`）**
   - 现状：分配任务目录名时，除了内存 `taken` 集合外，额外做 `lstatSync` 检查以防 APFS 大小写不敏感导致目录/归档/Worktree 冲突。
   - 待讨论：核对当前 slug 生成规则是否仍可能撞大小写，是否保持该检查。
6. **持锁前任务 ID 预检（`src/application/run-control.ts:346-350`、`src/application/run-prepare.ts:80-83`）**
   - 现状：拿锁之前先校验任务 ID 格式与存在性，避免为非法/不存在的 ID 在 `.knit/.runtime/` 创建垃圾 `.lock` 文件。
   - 待讨论：确认该预检的留存方式与 `withTaskWriteLock` 重构后的配合。
7. **快照中途文件消失回退与单执行器 `executor` 省略（`src/application/workspace.ts:128`、`src/application/run-prepare.ts:193`）**
   - 现状：`workspace.ts:128` 在 `takeSnapshot` 与 `git hash-object` 之间文件被删时刷新为 `ABSENT_FINGERPRINT`；`run-prepare.ts:193` 对单执行器环节省略 `executor` 字段并在恢复匹配时用 `!run.executor` 判等。
   - 待讨论：单执行器是否保持省略 `executor`（还是显式写入统一形态）。
8. **CLI 免加载 Commander 快路径与跨宿主协议分治（`src/cli/knit.ts:29-43`、`src/adapters/antigravity/host-hook.ts` vs `desktop-host-hook.ts`、`src/adapters/pi/bridge.ts:788-799`）**
   - 现状：`knit.ts` 绕过 commander 直接分发 `--pi-bridge-path`/`hook`/`--version` 以降低钩子启动延迟；Antigravity 与 WorkBuddy/Qoder 因钩子协议字段不同分成两个适配器；Pi 任务选择写入原生会话树以支持分支切换。
   - 待讨论：确认这些启动延迟与宿主原生能力的边界划分是否最优。
9. **少数低风险兼容性尾巴（`src/adapters/pi/bridge.ts:73,515`、`src/adapters/desktop-host-hook.ts:20`、`src/cli/task.ts:306`、`src/adapters/antigravity/isolation.ts:282`、`src/application/runtime-cleanup.ts:107-108`）**
   - 现状：`buildSessionProjection?()` 兼容旧版 Pi API、`CLAUDE_PROJECT_DIR` 环境变量兜底、手写 Commander 英文报错串、异步超时伪造 `spawnSync ... ETIMEDOUT` 诊断串、无锁 `.json` 会话清理分支。
   - 待讨论：逐条判断哪些可以彻底退役、哪些仍有实际运行价值。

## 完成条件

### Requirement: 逐项完成 9 类运行期边界的复核与决策定稿
#### Scenario: 形成每项边界的保留或改造结论
- WHEN 与用户逐条核对清单中的 9 项运行期与平台边界（对照当前代码证据与运行环境约束）
- THEN 每一项都得出明确结论（保留原样 / 修正注释或文档 / 拆出后续改造任务），并将需落地的改造登记为独立任务或更新进设计文档

## 待澄清

## 相关资料

- `.knit/tasks/archive/2026-12/12-05-codebase-cleanup/design.md#后续复核的合理边界` — 与本次边界复核关联的总设计说明
- `.knit/tasks/archive/2026-12/12-05-cleanup-boundary-tails/task.md` — 本次复核后落地的兼容尾巴与微末收口任务（`k-63c057a541c5`）
- `src/infrastructure/fs.ts` — 原子写与跨卷移动回滚
- `src/infrastructure/process.ts` — 沙箱 ps 回退、进程组信号与 SQLite 文件锁
- `src/adapters/antigravity/isolation.ts` — Antigravity 沙箱规则与预检
- `src/application/run-usage.ts` — 用量增量与时间戳过滤
- `src/application/task-store.ts` — 任务目录分配与大小写冲突检查
- `src/cli/knit.ts` — CLI 入口与快路径分发

## 结果

已完成全部 9 项运行期安全与平台边界逐项核查并与用户定稿：1）fs.ts 原子写与跨卷 EXDEV 回滚：保留原样；2）process.ts 沙箱禁 /bin/ps 时的 pidAlive 回退、进程组信号跳过自身与 BSD 僵尸组 EPERM 兜底、SQLite 锁取锁后 inode/dev 复核：保留原样；3）antigravity/isolation.ts 沙箱规则、兼容目录与悬空软链预检：当前保留原样，待未来新版 agy 原生隔离成熟后再整体评估退役；4）run-usage.ts 缺失 SessionStart 续聊时间戳回退：保留 3 行回退，已在 k-63c057a541c5 清理过时注释并改直接导入 parseJson；5）task-store.ts macOS APFS 大小写折叠重名复检：保留原样；6）run-lock.ts 与 run-prepare.ts 持锁前任务 ID 预检：保留边界，已在 k-63c057a541c5 改用预编译 TASK_ID_REGEX；7）workspace.ts 快照中途文件消失回退与单执行器省略 executor：保留原样；8）knit.ts 免加载 commander 快路径与宿主协议分治：保留原样；9）5 处兼容尾巴与审查微末收口：保留 desktop-host-hook.ts 的 CLAUDE_PROJECT_DIR（第三方宿主现行协议）与 runtime-cleanup.ts 无锁过期会话清理逻辑（已修正注释），其余兼容尾巴（buildSessionProjection、task cancel 英文报错、isolation.ts 伪造 spawnSync ETIMEDOUT、parseJson 转导、run-execute.ts 多余可选链、agents.ts 冗余导出、Antigravity 窗格 PI_* 过滤统一）均已在独立任务 清理边界复核确认的兼容尾巴与微末收口项（k-63c057a541c5，提交 8a73ff1）完成清理并全量验证通过。
