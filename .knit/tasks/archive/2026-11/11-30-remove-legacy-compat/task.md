---
id: k-66cd62d1e435
title: 删除旧版本兼容逻辑
status: delivered
stage: null
verification: independent
parent: k-866d24a0e223
dependsOn:
  - k-e03b4496a51a
priority: P1
createdAt: 2026-11-30T02:22:56.870Z
---

## 目标与范围

Knit 不再兼容任何旧版本。为旧版 Knit 写下的数据、留下的文件、用过的格式而保留的分支、提示和迁移说明全部删掉，代码和文档只描述现行格式。用户在 2026-11-30 明确说明：「我们现在不需要兼容任何老版本」。

**什么算兼容逻辑**：代码之所以存在，只是因为旧版本的 Knit 写过另一种格式的数据、在项目里留过文件，或者用过另一种入口。下面这些不算，保留：

- `knit upgrade` 命令本身，它负责刷新模板、合并配置，是现行功能。
- 处理运行中自然出现的“旧”状态的代码，比如过期的锁、PID 复用、Worktree 里过时的任务目录、`--abort` 恢复。这里的“旧”指时间上较早，不是版本较早。

已知的候选如下，执行者要逐个核实。确认属于兼容逻辑的删掉，不属于的在报告里写明理由。下面没列到、但符合定义的也要一起处理：

- `legacyStandardCopies`，以及 `knit init` 和 `knit standards list` 里的「旧版副本」提示（`src/application/project-config.ts`、`src/cli/project.ts`）。
- 任务点名旧版 init 复制进项目的通用规范路径时，解析到内置资源（`src/domain/standards.ts`）。
- 快照的「旧快照只有原始字节指纹」比较分支（`src/application/workspace.ts`）。这一项涉及快照保护。
- 主会话钩子里，旧会话只有整段摘要、没有分块摘要时的处理（`src/application/host-hook.ts`）。
- 进程启动标识的旧格式比较：只有 `lstart`、不带可执行名（`src/infrastructure/process.ts` 的 `sameProcessStart`）。
- 续聊时「旧执行没有规范摘要」的回退原因（`src/application/run-prepare.ts`）。没有摘要时仍应回退新会话，只是不再把它当作旧版情形来描述。
- `record.json` 里旧版本缺省字段的兜底，比如 `src/domain/progress.ts` 注释里「旧的单执行器失败」。要先核实这是不是现行的非并行执行路径；如果是，就保留，只改注释。
- Pi「完整扩展副本换成薄壳」的迁移路径，包括代码里识别完整副本的逻辑（如果有），以及 `AGENTS.md`、`docs/design/DESIGN.md` 第 10 节、`docs/AGENT-INTEGRATION.md` 里的说明。
- 只为记录来历、而不说明现状的注释，比如 `src/domain/task-requirements.ts` 的「从旧代码搬来」。

文档同步：DESIGN.md 第 4 节的「旧副本迁移」、第 10 节第 8 条的「旧版内置规范副本按第 4 节提示迁移」、`docs/README.md` 第 4 节的摘要、`README.md` 里「旧版 init 生成的同名文件」和 `standards list` 的「旧版副本」说明，都改成只描述现行行为。CLI 的 `--help` 描述也同步修改。

测试：删掉只为兼容旧格式而写的测试用例。现行格式的测试保留并照常通过。

不做：

- 不动 `.knit/tasks/archive/`。
- `record.json` 中 `runs[].agent`、`runs[].resumeId` 等旧版执行记录缺省字段的兜底也一并删除。用户在 2026-11-30 决定：删除兜底，允许旧归档在 `knit task show` 时报缺字段，归档文件保持原样（本仓库约有 34 份归档记录受影响）。只要求归档能用 `task list --archive` 列出，不要求旧归档能用 `task show` 完整读取。
- 不改本仓库 `.knit/` 下的配置、流程和规范。主检出里的未提交改动由用户自己处理。

交付：改动留在任务分支上，报告逐项列出删掉了什么、保留了什么以及理由。

## 完成条件

### Requirement: 兼容逻辑已删除
#### Scenario: 候选逐项有结论
- WHEN 对照「目标与范围」里的候选清单阅读执行报告
- THEN 每个候选都写明删除或保留，保留的给出不属于旧版兼容的依据

#### Scenario: 残留关键词有说明
- WHEN 在 `src/`、`assets/`、`README.md`、`AGENTS.md`、`docs/` 中运行 `grep -rnE '旧版|旧格式|旧副本|legacy|Legacy|兼容|薄壳'`
- THEN 每条剩下的命中都在报告里说明为什么保留；上面点名的文档段落和 CLI 帮助不再提旧版副本、旧格式或迁移步骤

### Requirement: 现行行为不变
#### Scenario: 测试和本仓库数据照常工作
- WHEN 运行 `npm run typecheck`、`npm run build`、全量 `npm test`，再在 Worktree 根目录运行 `node dist/cli/knit.js task list`、`node dist/cli/knit.js task list --archive` 和 `node dist/cli/knit.js standards list`
- THEN 全部通过，三条命令输出正常，所有归档任务都能列出

#### Scenario: 核心链路行为不变
- WHEN 审查者逐个核对删除项
- THEN 删掉的确实是旧版兼容逻辑，现行格式的快照比较、进程身份比较、续聊回退和钩子注入行为没有变化

## 待澄清

无。

## 相关资料

- `docs/design/DESIGN.md#4-规范` — 含「旧副本迁移」，要改成只描述现状
- `docs/design/DESIGN.md#10-用-knit-开发-knit` — 含薄壳迁移和旧版副本说明
- `README.md` — 含旧版 init 副本和 `standards list` 的旧版副本说明
- `.knit/tasks/11-30-cleanup-legacy/task.md` — 主任务，说明整体方向和不做的范围

## 结果

已删除全部旧版本兼容逻辑，包括旧版通用规范副本扫描与路径重定向、旧快照整批原始字节比较、主会话钩子旧整段摘要恢复、进程旧格式启动标识、record.json 中 runs[].agent 与 runs[].resumeId 缺字段兜底、从失败文案推断 resumeBlocked、Antigravity 旧钩子链接清理及对应文档与帮助说明；单执行器省略 batchId 后原地重试确认为现行路径已保留并修正注释。四个场景均满足。验证情况：实现者跑了 typecheck、build、全量 npm test（701/701，含跨文件系统）及 CLI 验收；Antigravity 独立审查结论 pass；主会话补跑审查沙箱受限的 6 个测试文件（219/219 全通过）。已知影响：交付后清理过期运行目录若扫到本仓库 34 份缺字段旧归档，会发出告警并保留候选目录。
