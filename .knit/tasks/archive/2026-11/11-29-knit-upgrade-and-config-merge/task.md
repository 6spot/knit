---
id: k-3d44d7859c03
title: 新增 knit upgrade 与结构化合并升级并明确 init --force 语义
status: delivered
stage: null
verification: self
parent: k-2a390dcd0ddb
dependsOn:
  - k-7ca9e01270b3
priority: P1
createdAt: 2026-11-29T13:59:28.954Z
---

## 目标与范围

将“安全升级已有 Knit 项目（保留用户定制）”与“强制重置出厂模板”彻底拆分为两条清晰路径，并让老项目的 `.knit/config.json`、共享 `settings.json` 与 `.knit/.gitignore` 在升级时能平滑演进、不再静默跳过或粗暴覆盖。

改动范围与思路：

- **完善默认 `config.json` 模板（`assets/templates/config.json`）**：
  - 显式写出主要可配置项的默认值（`handoff`、`runtime`、`worktree`、`run.mode`），使新初始化和升级后的项目能直接看到新版支持的常用配置项，无需翻文档猜字段。
- **新增独立命令 `knit upgrade`（`src/cli/knit.ts`、`src/cli/project.ts`、`src/application/init.ts` 或独立升级模块）**：
  - 面向已存在 `.knit/` 目录的项目（无 `.knit/` 时明确报错提示运行 `knit init`），支持 `--dir <目录>` 及可选宿主参数；所有修改写入前先将有差异的原文件按项目相对路径备份到 `.knit/.runtime/backups/<时间>/`。
  - **纯 Knit 受管桥接**（已安装宿主的 `.pi/extensions/knit.ts`、`.agents/plugins/knit/*`、`.workbuddy/knit-hook.sh`、`.qoder/knit-hook.sh`）：有差异时更新为新版模板，缺失时补齐。
  - **`.knit/config.json` 结构化合并**：
    - 保留用户已填写且符合当前 `ConfigFileSchema` 的合法字段值（递归按字段合并对象）；
    - 补齐模板中新增且用户未填写的默认字段；
    - 清理当前 schema 已废弃/不再识别的旧字段，以及原值类型与现行 schema 冲突且无法保留的坏字段时，用模板缺省替代并明确列出被清理/替换的键路径与备份路径；若原文件本身不是合法 JSON，则拒绝静默覆盖并报错提示手工修复或改用 `knit init --force`。
  - **共享宿主设置（`.workbuddy/settings.json`、`.qoder/settings.json`）钩子级合并**：
    - 若项目已安装对应宿主，仅更新或补齐 Knit 自己的 `SessionStart`、`UserPromptSubmit`、`PreToolUse` 钩子条目，完整保留用户原有的其他顶层配置、自定义权限与非 Knit 钩子；若原 JSON 语法损坏则报错拒绝静默覆盖。
  - **`.knit/.gitignore` 按行合并**：保留用户自定义行，仅补齐模板中缺失的忽略条目（如 `.runtime/`）。
  - **用户定制文件（`.knit/workflow.yaml`、`.knit/agents/implement.md`、`.knit/agents/review.md`）**：升级时**默认绝不覆盖**（缺失时补齐）；升级末尾自动运行一次 `readWorkflow` 校验，若存在不兼容旧字段或语法问题直接逐行报告，提醒用户按行号调整。
  - 输出清晰的升级摘要：逐类列出已更新、已合并（含新增/清理的 `config.json` 字段与合并的钩子）、已保留、备份目录及流程校验结果。
- **明确 `knit init --force` 语义（`src/application/init.ts`）**：
  - `knit init --force` 统一表示为“备份后将全部核心模板与已启用/指定宿主模板（包含 `.knit/config.json` 与 `.knit/.gitignore`）恢复为出厂模板”，消除“强制覆盖却跳过 `config.json`”的反直觉。普通 `knit init`（不带 `--force`）行为保持不变：只补缺失，不改已有文件。
- **测试与文档**：
  - 覆盖 `knit upgrade` 对老旧 `config.json`（含废弃字段、缺新字段、自定义值、坏 JSON）、共享 `settings.json`（含用户自定义钩子与字段）、`.gitignore`（含自定义行）、保留 `workflow.yaml` / 角色文件并触发校验、以及 `knit init --force` 恢复 `config.json` 的完整单测。
  - 同步更新 `docs/design/DESIGN.md`（§3、§10）与 `AGENTS.md`（本仓库刷新副本说明，区分 `knit upgrade` 与 `knit init --force`）。

范围外：不在此任务中将 `.pi/extensions/knit.ts` 改为薄转发壳（归 `k-33133c358e51`）；不修改本仓库已生成的 `.pi/extensions/knit.ts` 或执行全局 `npm run pack:install`。

## 完成条件

### Requirement: `knit upgrade` 安全升级已有项目并保留用户配置

#### Scenario: 老项目升级时智能合并 `config.json`、共享 `settings.json` 与 `.gitignore`

- GIVEN 一个已有 `.knit/` 的项目，包含：带有合法自定义值和已废弃旧字段的 `.knit/config.json`、带自定义非 Knit 钩子的 `.workbuddy/settings.json` 或 `.qoder/settings.json`、带自定义行的 `.knit/.gitignore`，以及已定制模型和提示词的 `.knit/workflow.yaml`、`.knit/agents/implement.md`
- WHEN 运行 `knit upgrade`
- THEN 原有差异文件先备份到 `.knit/.runtime/backups/<时间>/`；`.knit/config.json` 保留用户合法值、补齐模板新增默认项、移出已废弃旧字段并能通过 `loadConfig`；共享 `settings.json` 保留用户的其他设置和非 Knit 钩子且补全/更新 Knit 钩子；`.knit/.gitignore` 保留用户行并补齐缺失条目；`.knit/workflow.yaml` 与角色文件内容一字未改，且升级输出列出变更摘要与流程校验结果。

#### Scenario: 损坏 JSON 安全拒绝与 `knit init --force` 完整重置

- GIVEN 项目的 `.knit/config.json` 或已安装宿主的 `settings.json` 为非法 JSON，或用户希望将全部模板恢复出厂
- WHEN 分别运行 `knit upgrade`（针对非法 JSON）和 `knit init --force`
- THEN `knit upgrade` 对损坏 JSON 报错拒绝覆盖而不破坏原文件；`knit init --force` 将所有有差异的核心模板（包含 `.knit/config.json` 与 `.knit/.gitignore`）及已启用/指定宿主模板备份后恢复为当前出厂模板。

#### Scenario: 类型检查、构建、打包校验与全量测试通过

- WHEN 运行 `npm run typecheck`、`npm run build`、`npm run pack:check` 及全量 `npm test`（修改了公共模板）
- THEN 全部通过，且 `docs/design/DESIGN.md` 与 `AGENTS.md` 已同步更新。

## 待澄清

## 相关资料

- `src/application/init.ts`、`src/application/project-config.ts`、`src/contracts/host.ts`、`src/cli/knit.ts`、`src/cli/project.ts`
- `assets/templates/config.json`、`assets/templates/gitignore`、`assets/templates/workbuddy/settings.json`、`assets/templates/qoder/settings.json`
- `test/init.test.mjs`、`test/bridge.test.mjs`、`test/host-hook.test.mjs`
- `docs/design/DESIGN.md`、`AGENTS.md`

## 结果

已实现 knit upgrade，在写入前备份差异原件，按字段合并 config.json、按钩子合并共享宿主设置、按行补入忽略规则，并校验保留的自定义工作流。普通 init 只补缺失，init --force 备份后恢复全部选中模板。临时项目验证四种宿主、重复升级、坏 JSON、工作流行号及强制重置。类型检查、构建、pack:check（78 个文件）和定向测试 43/43 通过。独立卷全量 695/695，0 失败，0 跳过。
