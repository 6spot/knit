---
id: k-bd198c4bb0bd
title: 补齐任务目录 slug 命名提示与标题英文回退提取
status: delivered
stage: null
workflow: feature
verification: self
parent: null
dependsOn: []
priority: P2
createdAt: 2026-12-05T12:32:16.625Z
---

## 目标与范围

解决主会话创建任务时因漏传 `--slug` 导致目录名频繁退化为 `MM-DD-task`、`MM-DD-task-2` 的问题。遵循不增加机械硬阻断的原则（不把 `--slug` 改为必填），通过补齐宿主提示词、工具参数描述、内置规范引导，并在未显式提供 `--slug` 时支持从含英文词的 `--title` 自动提取短名：

1. **宿主规则模板与本仓副本**：更新 `assets/templates/agents/plugins/knit/rules/AGENTS.md`（及本仓 `.agents/plugins/knit/rules/AGENTS.md`），在 `knit task new` 示例中加上 `--slug <英文短名>`。
2. **Pi 工具说明与参数描述**：更新 `src/adapters/pi/bridge-tools.ts` 中 `knit_task` 的 `description` 与 `slug` 参数的 `description`，写明建草稿时应提供简短英文 kebab-case 短名（如 `fix-login-timeout`），用于任务目录名和任务分支名。
3. **内置讨论规范**：更新 `assets/standards/discussion.md` 建草稿规则，明确建草稿时提供有辨识度的英文短名 `--slug`（kebab-case），避免目录名退化为 `MM-DD-task`。
4. **CLI 帮助文案与未传 `--slug` 时的标题英文提取**：
   - 更新 `src/cli/task.ts` 的 `--slug` 帮助文案；不把 `--slug` 改成硬性必填。
   - 当未显式传 `--slug` 时，`createTask`（`src/application/task-store.ts`）优先从 `--title` 提取 ASCII 英文短名（清洗后转小写 kebab-case，限制合理长度），提取不到（如纯中文标题）才退回 `"task"`；显式传入 `--slug` 时保持现有大小写与清洗行为不变。
5. **测试覆盖**：在既有任务生命周期/存储测试中补充未传 `--slug` 时英文标题提取与纯中文标题退回 `"task"` 的用例（以及核对既有省略 `--slug` 测试不回归）。

范围外：不把 `--slug` 改为必填参数；不重命名历史归档目录。

## 完成条件

### Requirement: 各宿主提示词、工具声明与内置规范均明确引导提供英文 `slug`
#### Scenario: 核对模板、工具描述与内置规范文本
- WHEN 检查 `assets/templates/agents/plugins/knit/rules/AGENTS.md`、`.agents/plugins/knit/rules/AGENTS.md`、`src/adapters/pi/bridge-tools.ts`、`assets/standards/discussion.md` 和 `src/cli/task.ts`
- THEN 均已明确写出建任务时提供英文短名 `slug`（如 kebab-case），且未新增机械必填阻断

### Requirement: 省略 `--slug` 时优先从含英文词的标题提取短名，纯中文仍退回 `task`
#### Scenario: 英文标题、混合标题、纯中文标题与显式 `--slug` 行为核对
- WHEN 运行 `knit task new --title "Fix login timeout"`（不传 `--slug`）、`knit task new --title "修复登录超时"`（不传 `--slug`）及显式传 `--slug CustomName`
- THEN 英文标题生成 `MM-DD-fix-login-timeout`，纯中文标题退回 `MM-DD-task`，显式 `--slug` 保持既有行为

### Requirement: 构建、打包与全量测试通过
#### Scenario: 触及公共模板与任务创建后全量验证
- WHEN 运行 `npm run typecheck && npm run build && npm run pack:check && npm test`
- THEN 全部通过，0 失败

## 待澄清

## 相关资料

- `assets/templates/agents/plugins/knit/rules/AGENTS.md` — Antigravity 主会话规则模板
- `src/adapters/pi/bridge-tools.ts` — Pi `knit_task` 工具声明与参数描述
- `assets/standards/discussion.md` — 内置讨论规范（建草稿引导）
- `src/cli/task.ts` — `knit task new` CLI 选项定义
- `src/application/task-store.ts` — `createTask` 目录 `slug` 生成逻辑

## 结果

已补齐各入口任务目录 slug 命名提示与省略 --slug 时的标题英文短名回退提取（7 个文件）：更新 assets/templates/agents/plugins/knit/rules/AGENTS.md 及本仓 .agents/plugins/knit/rules/AGENTS.md、src/adapters/pi/bridge-tools.ts、assets/standards/discussion.md 与 src/cli/task.ts 帮助文案；src/application/task-store.ts 在省略 slug 时优先从 title 提取小写 kebab-case（≤48 字符，无尾随 -），纯中文退回 task，显式 --slug 保持既有行为；test/task-lifecycle.test.mjs 新增 5 组用例。验证：git diff --check、npm run typecheck、npm run build、npm run pack:check（91 文件 clean）与全量 npm test（752 项：742 通过、0 失败、10 跳过）全部通过。
