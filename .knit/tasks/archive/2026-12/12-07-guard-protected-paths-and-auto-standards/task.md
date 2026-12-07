---
id: k-4b7aedcbfa09
title: 明示受保护路径边界并消除重复规范引用
status: delivered
stage: null
workflow: feature
verification: self
parent: null
dependsOn: []
priority: P2
createdAt: 2026-12-07T01:17:06.346Z
---

## 目标与范围

解决主会话与执行者之间的两处信息不对称盲区：
1. 执行者受系统硬保护禁止修改 `.knit/standards/`、`.knit/workflow.yaml`、`.knit/config.json` 及流程角色文件（改了直接判失败），但主会话规范未说明该限制，导致主会话将修改规范写进待派发任务的产出和完成条件，执行者一启动即冲突停摆。
2. 根目录 `AGENTS.md` 和已声明适用环节的全局规范（如 `stages: [implement, review]` 的 `.knit/standards/development.md`）会自动注入执行者上下文，但主会话规范未明示不要列进「相关资料」，导致 `AGENTS.md` 被 `handoff` 作为 `<material>` 重复内联，`.knit/standards/development.md` 也被诱导重复读取。

具体改动：
1. **更新内置主会话规范与模板**：
   - `assets/standards/discussion.md`（「谁来做」）：明示执行者受保护路径（`.knit/standards/` 下的文件、`.knit/workflow.yaml`、`.knit/config.json` 与流程引用的角色文件）及禁提交/切分支限制；凡涉及修改受保护路径的事项，不得派发给执行者，由主会话直接完成或在任务收尾时补改。
   - `assets/standards/task-writing.md`：在边界约束处明示待派发任务的产出和完成条件不得要求修改上述受保护路径；在资料引用处明示根目录 `AGENTS.md`、内置规范及已声明适用环节的全局规范会自动注入，不要列进「相关资料」，「相关资料」只列按需领域规范（`stages: []`）和任务所需的具体文档/章节。
   - `assets/templates/tasks/bootstrap-standards.md`：将“留待骨架建立后补充”明确为“留待骨架建立后由主会话补充，不要写进派发给执行者的任务”。
   - `docs/design/DESIGN.md`：同步补充 `task ready` / `run start` 的非阻断提示与根目录 `AGENTS.md` 交接去重说明。
2. **代码层去重与非阻断提醒**：
   - `src/application/handoff.ts`：交接拼装 `<material>` 时跳过根目录 `AGENTS.md`（避免与宿主自动加载的 `AGENTS.md` 重复内联）；提供纯检查函数汇总两条非阻断提示：
     - 任务需求正文（排除「相关资料」区段）提到受保护路径（`.knit/standards/`、`.knit/workflow.yaml`、`.knit/config.json` 或流程角色文件）时提示主会话改由主会话处理；
     - 「相关资料」中列出了根目录 `AGENTS.md` 或已按目标环节自动注入的规范时提示不必重复列出。
   - `src/domain/task-requirements.ts`：提供从需求正文提取受保护路径引用的纯函数。
   - `src/application/task-lifecycle.ts`、`src/cli/task.ts`、`src/application/run-prepare.ts`、`src/cli/run.ts`：在 `knit task ready` 和 `knit run start` 的成功输出中打印上述非阻断提示（不阻断确认与派发，不破坏既有回执格式）。
3. **补充测试**：在对应主题测试文件（`test/handoff.test.mjs`、`test/task-lifecycle.test.mjs`、`test/run-prepare.test.mjs` 或 `test/task-domain.test.mjs`）覆盖纯逻辑、交接去重和 CLI 非阻断提示。

范围外：不改动 `protectedChanges` 的判定和结算失败规则；不执行 `npm run pack:install`。本任务由主会话直接完成。

## 完成条件

- `assets/standards/discussion.md`、`assets/standards/task-writing.md`、`assets/templates/tasks/bootstrap-standards.md` 和 `docs/design/DESIGN.md` 已按上述要求更新且表述一致。
- 交接拼装时，根目录 `AGENTS.md` 即使写在「相关资料」里也不会再被内联为 `<material>`（子目录的 `AGENTS.md` 不受影响）。
- `knit task ready` 与 `knit run start` 在正文（排除「相关资料」）提到受保护路径，或「相关资料」包含根目录 `AGENTS.md` / 已按环节自动注入的规范时，输出清晰的非阻断提示且正常返回成功；无命中时不额外输出提示行。
- 新增单测覆盖上述规则与边界；`npm run typecheck`、`npm run build` 和全量 `npm test` 全部通过。

## 待澄清

无。

## 相关资料

- `docs/design/DESIGN.md#4. 规范` — 核对规范自动注入与受保护路径设计表述
- `docs/design/DESIGN.md#5. 交接` — 核对交接资料内联与去重设计表述
- `src/domain/task-requirements.ts` — 需求正文解析入口
- `src/application/handoff.ts` — 交接资料过滤与规范加载
- `src/application/task-lifecycle.ts` — `readyTask` 确认逻辑
- `src/application/run-prepare.ts` — `prepareRun` 派发准备逻辑

## 结果

已在内置主会话规范（discussion.md、task-writing.md、bootstrap-standards.md）与 DESIGN.md 明示执行者受保护路径及自动注入规则；交接层对根目录 AGENTS.md 去重不再作为 material 重复内联；knit task ready 与 knit run start 新增正文受保护路径及重复自动注入引用的非阻断提示；补充单测并跑通 npm run typecheck、npm run build 和全量 npm test（748 pass / 0 fail / 10 skipped）。
