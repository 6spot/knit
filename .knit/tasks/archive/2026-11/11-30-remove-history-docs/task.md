---
id: k-e03b4496a51a
title: 删除历史文档与验证日志
status: delivered
stage: null
verification: self
parent: k-866d24a0e223
dependsOn: []
priority: P1
createdAt: 2026-11-30T02:22:56.763Z
---

## 目标与范围

仓库里的文档只介绍当前功能。一次性研究报告、演练的原始日志、重构前的旧版统计都删掉，需要追溯时去 Git 历史里找。用户决定：「仅仅保留当前最新的功能的相关的介绍与文档，多余的该删除掉就删除掉」。

要做的：

1. **删除 `docs/research/file-granularity-and-test-review.md`。** 这是基于提交 `bf0108a` 的一次性盘点报告，收敛方案已经由 11-24 那批 consolidate 任务落地，不再是现行资料。
2. **`validation/` 压缩成一页汇总。** 删掉各子目录里的原始日志、证据 JSON 和一次性脚本，新建一份汇总页，推荐 `docs/VALIDATION.md`。每条验证写清日期、平台和版本、验证范围、结论、遗留问题，以及能在 Git 历史里定位原始记录的提交号，内容从各子目录的 `README.md` 摘取。`slim-h5-2026-11` 只是当初整理文档用的脚本，不是验证，不收进汇总。汇总完成后删除整个 `validation/` 目录，并删掉 `.gitignore` 里的 `validation/*/.work/` 一行。
3. **处理测试对 `validation/` 的读取。** `test/bridge.test.mjs` 约第 716 行从 `validation/slim-h1-2026-11/logs/` 读取存档日志作为夹具。要么把测试真正用到的那几份文件移到 `test/` 下的夹具目录，要么在不降低覆盖的前提下改写断言。删除 `validation/` 后，测试不能再依赖它。
4. **精简 `docs/design/DESIGN.md` 第 11 节。** 第 11 节「不做与延后」那张表附的是重构前旧 Knit 的用量统计，比如「被 27 个文件引用」「93 个任务里 13 个用过」，删掉这些统计，改成一份简短的不做清单：每项只写不做什么，以及现在用什么替代。正文其他地方提到「旧 Knit」「重构之前」的历史叙述，按同样的思路删除或改写成现状描述。
5. **同步链接和索引。** `docs/README.md` 的研究和验证记录两节、`AGENTS.md` 里「验证记录」的链接、`README.md` 和 `docs/` 下其余文档中指向已删除文件的链接都要改，目标是新的汇总页或直接删掉。`docs/research/REX-PANE.md` 若有重构前旧实现的历史叙述，也一并删除，保留现行接口和核实结论。

不做：

- 不动 `.knit/tasks/archive/`，也不动 `docs/AGENT-INTEGRATION.md` 指向归档任务的链接。
- 不改源码和源码里的兼容逻辑，那是后续任务「删除旧版本兼容逻辑（k-66cd62d1e435）」的范围。DESIGN.md 第 4 节「旧副本迁移」、第 10 节「换成薄壳」等描述旧版兼容的段落也留给那个任务，本任务不碰。
- 不改 `.knit/.runtime/`，那是本机运行数据，没有入库。

交付：改动留在任务分支上，在报告里列出删除的文件和汇总页的位置。

## 完成条件

### Requirement: 历史文档已删除
#### Scenario: 研究报告和验证日志不在仓库中
- WHEN 在任务分支上列出仓库文件
- THEN `docs/research/file-granularity-and-test-review.md` 和 `validation/` 目录不存在，`.gitignore` 里没有 `validation/` 相关规则

#### Scenario: 验证记录有汇总
- WHEN 打开新建的验证汇总页
- THEN 它覆盖 `adversarial-review-resume`、`multi-host-main-session`、`slim-h1-2026-11`、`slim-linux-2026-11`、`slim-rex-2026-11`、`worktree-drill-2026-11` 六项，每项有日期、平台、范围、结论和定位原始记录的提交号

### Requirement: 文档只描述现状
#### Scenario: 设计第 11 节不含旧版统计
- WHEN 阅读 DESIGN.md 第 11 节
- THEN 不再出现旧 Knit 的用量、行数、引用数统计

#### Scenario: 没有失效链接
- WHEN 对仓库内的 `*.md`（排除 `node_modules/`、`.knit/tasks/archive/`、`.knit/.runtime/`）解析相对链接并核对目标路径，同时运行 `grep -rn "validation/\|file-granularity" --exclude-dir=node_modules --exclude-dir=.git --exclude-dir=archive --exclude-dir=.runtime .`
- THEN 没有指向不存在文件的链接，grep 只剩变量名、字段名里的 `validation`，没有指向已删除文件的引用

### Requirement: 测试照常通过
#### Scenario: 全量测试
- WHEN 运行 `npm run typecheck` 和全量 `npm test`，因为本任务改到了测试夹具
- THEN 全部通过，且没有测试再读取 `validation/`

## 待澄清

无。

## 相关资料

- `docs/README.md` — 要同步修改的文档索引
- `docs/design/DESIGN.md#11-不做与延后` — 要精简的第 11 节
- `test/bridge.test.mjs` — 读取 `validation/` 存档日志的测试
- `.knit/tasks/11-30-cleanup-legacy/task.md` — 主任务，说明整体方向和不做的范围

## 结果

已删除文件粒度研究报告和整个 validation/ 目录，六项验证汇总到 docs/VALIDATION.md，每项附原始记录的提交号。设计第 11 节改成「不做的功能／当前做法」两栏，失效链接已修复。桥接测试改用 test/fixtures/pi-notice 夹具。五个场景全部满足。验证情况：执行者跑了全量 npm test（704/704）、pack:check 和链接检查；主会话复跑了 bridge 相关测试（45/45）。
