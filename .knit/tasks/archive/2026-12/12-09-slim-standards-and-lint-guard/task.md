---
id: k-f5f51c2f77b6
title: 落地 B1 精简规范与架构静态检查闭环
status: delivered
stage: null
workflow: feature
verification: self
parent: null
dependsOn: []
priority: P2
createdAt: 2026-12-09T03:47:07.212Z
---

## 目标与范围

依据多模型对抗盲法消融实测（归档任务 `k-7899c2df122a`）的实证结论，落地已验证的 **B1 方案**：将可机械化的代码红线与分层边界下沉到带具体修复提示的本地检查闭环，把本仓库 `implement` 热路径总上下文从 ~21.1 KB 压到 ≤ 9 KB，并将内置 `assets/standards/engineering.md` 调整为按需引用（`stages: []`），避免额外散文稀释模型注意力与增加无效 token 消耗。

### 明确做法与防漂移边界

1. **静态代码检查脚本 `scripts/lint-code.mjs` 与 `package.json`**
   - 零新增依赖：复用仓库已有 `devDependencies` 中的 `typescript` Compiler API，仅扫描 `src/**/*.ts`（不扫 `test/` 或 `dist/`）。
   - 严格限定只检查以下 **6 条无争议硬边界**，每条报错输出 `<相对路径>:<行>:<列>` 与具体修复提示（失败退出码 `1`，通过退出码 `0`）：
     1. 禁止 `any`（`AnyKeyword`）；
     2. 禁止 `import * as`（`NamespaceImport`）；
     3. 禁止类型位置写 `import("...")`（`ImportTypeNode`）；
     4. 禁止无逻辑增量的空壳重导出文件（barrel，文件内全为 `export ... from ...`）；
     5. 精准版 `prefer-const`：仅拦截声明后在同一作用域内从未被重新赋值的 `let`（允许流式读取、游标、`try/finally` 句柄正常用 `let`）；
     6. 精准版 `no-else-return`：仅拦截 `if` 分支已通过 `return`/`throw`/`continue`/`break` 提前结束后的冗余 `else`（允许互斥副作用分支正常写 `if (...) a(); else b();`）。
   - **明确禁止**：不得把所有 `let` 或所有 `else` 做成硬拦，不得回头大改现有 60 处合理 `let` 与 15 处合理 `else`。
   - 在 `package.json` 的 `scripts` 中增加 `"lint": "node scripts/lint-code.mjs"`；保持 `scripts/` 位于 npm 发布白名单之外（`npm run pack:check` 须通过）。

2. **分层架构测试 `test/architecture.test.mjs` 与清理既有唯一越界**
   - 新增 `test/architecture.test.mjs`（同样复用 `typescript` Compiler API 解析静态/动态相对导入），锁定以下依赖矩阵，违规时打印 `<文件>:<行>` 与修复方向：
     - `src/contracts/` 仅可依赖 `src/contracts/`；
     - `src/domain/` 仅可依赖 `src/domain/`、`src/contracts/`；
     - `src/infrastructure/` 仅可依赖 `src/infrastructure/`、`src/contracts/`；
     - `src/adapters/<名称>/` 禁止跨适配器子目录互导（允许依赖 `src/adapters/` 顶层共享模块如 `desktop-host-hook.ts`）。
   - **清理既有唯一越界**（使 `test/architecture.test.mjs` 零白名单豁免通过）：
     - `src/infrastructure/paths.ts` 中的 `projectRelative(path: string)` 为纯路径语法函数（不接触文件系统），将其迁至 `src/contracts/primitives.ts`，并同步迁完 5 处内部调用方（`src/domain/workflow.ts`、`src/application/workspace.ts`、`src/application/task-lifecycle.ts`、`src/application/handoff.ts`、`src/application/run-finish.ts`），不保留多余空壳转发。

3. **本仓库热路径规范与角色模板精简（涉及受保护路径，由主会话直接完成）**
   - **根目录 `AGENTS.md`（目标 ~2.5–3 KB）**：
     - 将「架构与源码入口」三段散文压缩为 6–8 行源码入口映射表（覆盖 `cli/`、`application/`、`domain/`、`contracts/`、`infrastructure/`、`adapters/`）；
     - **必须保留**：4 条不可机械化判断红线（新增功能先追问必要性、提示优先于硬拦、高风险改动单独成任务与授权边界、分级测试范围）以及本仓库 dogfooding 运维红线（全局 `knit` 管理、`pack:install`、`knit upgrade` 与 `knit init --force` 覆盖定制配置的差异及备份路径）；
     - 在验证命令中补入 `npm run lint` 与 `node --test test/architecture.test.mjs`。
   - **`.knit/standards/development.md`（目标 ≤ 2.5 KB）**：
     - 删掉已被 `scripts/lint-code.mjs` 与 `test/architecture.test.mjs` 接管的条目（如 `any`、`import * as`、类型内 `import()`、空壳 barrel、跨层依赖方向、绝对化的“不用 `let` / 不写 `else`”）；
     - 保留范围控制、复杂度与测试分层等判断性约定，明确指明运行 `npm run lint` 和 `node --test test/architecture.test.mjs`。
   - **`.knit/standards/pitfalls.md`**：
     - 仅合并与 `development.md` 重复的测试分层条目，保留仍有价值的经验项（如真实数据形状、子模块、临时目录删除、幂等包裹、原子写文件及 `通用` / `deliver` 分区），不盲删。
   - **角色文件同步去重**：
     - `.knit/agents/implement.md`、`.knit/agents/review.md` 与 `assets/templates/agents/implement.md`、`assets/templates/agents/review.md` 同步删除与 `src/domain/report.ts` `stageRules()` 重复的 `changedPaths` 说明句，保留编号执行骨架与返工核对要点；
     - 保持 `.agents/plugins/knit/rules/AGENTS.md`（仅 9 行）不变。

4. **内置 `assets/standards/engineering.md` 改为按需加载（`stages: []`）**
   - 仅将 `assets/standards/engineering.md` 的 frontmatter `stages: [implement, review]` 改为 `stages: []`，保留正文内容供需要的任务在「相关资料」中按需点名 `knit:standards/engineering.md`。
   - 同步更新受影响的测试与文档（不删测试覆盖，仅按新契约对齐断言）：
     - `test/init.test.mjs`、`test/standards.test.mjs`、`test/host-hook.test.mjs`：按 `engineering.md` 不再自动注入 `implement`/`review` 更新期望列表；
     - `test/handoff.test.mjs`：对应调整默认系统提示断言；原测“「相关资料」重复列出自动注入规范提示”的用例改用仍自动注入的规范（如项目 `development.md` 或内置 `discussion.md`），保持提示机制覆盖不降级；
     - `docs/design/DESIGN.md`：更新关于 `knit:standards/engineering.md` 声明为 `stages: []` 按需引用的描述；
     - `scripts/eval/README.md`（及若需微调的 `test/eval.test.mjs`）：确认说明与测试一致。

### 范围外（禁止漂移触碰）
- 不修改 `src/adapters/antigravity/isolation.ts` 的只读预检 `preflightWorkspace`；
- 不删减 `src/domain/workflow.ts` 的行号索引 `SourcePositions` 或细粒度错误提示；
- 不合并 `qoder`/`workbuddy`/`antigravity` 宿主声明文件；
- 不执行 `npm run pack:install` 或 `knit upgrade`（单独授权与发版时处理）。

执行边界：
- 因涉及系统受保护路径（`.knit/standards/`、`.knit/agents/`），本任务由主会话直接实施，不派发外部执行者。

## 完成条件

### Requirement: 机械检查闭环无误报且覆盖硬边界
提供 `scripts/lint-code.mjs` 与 `test/architecture.test.mjs`，对仓库现行 `src/` 零报错，且能精准拦截新增违规并给出修复提示。

#### Scenario: 基线代码通过静态检查与架构测试
- WHEN 运行 `npm run lint` 与 `node --test test/architecture.test.mjs`
- THEN 两条命令均退出码 `0`
- AND `test/architecture.test.mjs` 不包含任何历史越界白名单豁免
- AND 既有合理 `let` 与非提前返回 `else` 不触发误报

#### Scenario: 新增违规被拦截并给出文件行号与修法
- WHEN 临时构造包含 `any`、未重赋值 `let`、`return` 后冗余 `else`、空壳 barrel 或 `domain/` 导入 `infrastructure/` 的源码样本（或在单测中校验）
- THEN 检查输出包含违规文件路径、行号与具体修复建议并退出非零

### Requirement: 热路径精简与内置工程规范按需加载
本仓库 `implement` 热路径上下文显著瘦身，且 `knit:standards/engineering.md` 改为按需引用，所有相关测试与设计文档保持一致。

#### Scenario: 热路径上下文与按需加载生效
- WHEN 在本仓库核对 `AGENTS.md`、`.knit/agents/implement.md`、`.knit/standards/development.md` 及 `pitfalls.md` 的 `implement` 分区总字节数
- THEN `implement` 热路径总上下文 ≤ 9 KB（不含按需点名规范）
- AND `knit standards list` 显示 `knit:standards/engineering.md` 为按需引用（`stages: []`），默认不自动注入 `implement`/`review`
- AND 任务「相关资料」点名 `knit:standards/engineering.md` 时仍可正常加载其正文

### 验证命令
- `npm run typecheck` 通过
- `npm run lint` 通过
- `npm run build` 通过
- `npm test`（全量测试）通过
- `npm run pack:check` 通过（确认 `scripts/` 不进入发布包）

交付形式：
- 主会话完成全部改动与验证后，经用户确认授权通过 `knit deliver` 提交归档。

## 待澄清

无。

## 相关资料

- `.knit/tasks/archive/2026-12/12-07-standards-ablation-eval/report.md` — 查看 B1/B2/A/C 多模型盲法消融评分卡、读取审计与分层裁剪建议依据
- `docs/VALIDATION.md#2026-12-09 面向智能体规范文本的多模型对抗盲法消融` — 核对实测环境与预注册裁剪规则判定结论
- `src/domain/report.ts` — 核对 `stageRules()` 已动态注入的 `changedPaths` 与 JSON 代码块规则，避免角色模板重复
- `src/infrastructure/paths.ts` — 查看待迁往 `src/contracts/primitives.ts` 的纯路径函数 `projectRelative`
- `docs/design/DESIGN.md` — 同步更新关于 `knit:standards/engineering.md` 为 `stages: []` 按需引用的说明

## 结果

已落地 B1 精简规范与架构静态检查闭环：新增 scripts/lint-code.mjs（6 类无误伤硬边界检查）与 test/architecture.test.mjs（零豁免分层检查），将 projectRelative 迁入 src/contracts/primitives.ts 并迁完全部调用方；精简 AGENTS.md、.knit/standards/{development,pitfalls}.md 与角色模板（implement 热路径上下文从 21.1 KB 降至 8.95 KB）；将 assets/standards/engineering.md 改为 stages: [] 按需引用并同步更新测试与 docs/design/DESIGN.md。验证：npm run typecheck、npm run lint（67 个 TS 文件全过）、npm run build、全量 npm test（769 项：759 通过、10 跳过、0 失败）与 npm run pack:check（91 个文件，scripts/ 未入包）全部通过。
