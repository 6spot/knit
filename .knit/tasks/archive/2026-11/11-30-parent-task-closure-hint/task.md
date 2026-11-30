---
id: k-b0887d8d3951
title: 最后活跃子任务归档时提示收尾父任务并补齐交付规范
status: delivered
stage: null
verification: independent
parent: null
dependsOn: []
priority: P2
createdAt: 2026-11-30T00:47:48.592Z
---

## 目标与范围

补齐“子任务全部结束后收尾父任务”的闭环：目前 `knit deliver` 仅在交付父任务时检查 `openChildren`，最后一个活跃子任务交付或取消后既没有 CLI 事实提示，内置交付规范 `assets/standards/delivery.md` 也未指导主会话核对并收尾父任务，导致父任务容易被遗留在活跃列表里。

遵循项目“CLI 以事实提示为主、不设机械硬拦截、信任 Agent 按规范自主推进”的原则，改动只增加事实提示与规范说明，**不新增任何强制阻断，也不自动修改或自动关闭父任务**（因为按任务拆分规范，父任务正文清单里可能还有尚未登记的下一批子任务）：

- **CLI 事实提示（`src/application/delivery.ts`、`src/cli/deliver.ts`、`src/application/task-lifecycle.ts`、`src/cli/task.ts`）**：
  - 当一个带有 `parent` 的任务经 `knit deliver` 交付归档，或经 `knit task cancel` 取消归档后，扫描活跃任务目录检查该 `parent`：
  - 若父任务仍在活跃目录（有效文档）且其名下已无其他活跃子任务，在交付/取消结果的返回数据中附带该父任务摘要（ID、标题、状态），并在 CLI 输出末尾打印一行清晰的事实提示（例如 `提示: 父任务 <标题>（<id>，<状态>）下已无活跃子任务；若清单中无待登记的后续子任务，可核对并收尾归档`）。
  - 若该任务无 `parent`、父任务已归档/不存在，或父任务下仍有其他活跃子任务，则不输出该提示；提示绝不影响交付或取消的成功状态与退出码。
- **内置交付规范（`assets/standards/delivery.md`）**：
  - 在收尾核对／授权与交付说明中补充：有父任务的子任务交付或取消后，检查父任务的清单与完成条件；若无待登记的后续子任务且无未决 `[blocking]`，**已有覆盖父任务或整组任务的交付授权时直接完成父任务收尾**（含必要时的 `task ready`、汇总 `task close` 与 `knit deliver` 归档，不重复确认），尚未获得授权时再提醒用户确认。
- **测试与文档**：
  - 在交付与任务生命周期测试中覆盖：
    - 父任务下还有其他活跃子任务时，交付/取消其中一个子任务不输出父任务收尾提示；
    - 交付或取消最后一个活跃子任务时，输出包含父任务标题、ID、状态的收尾提示，且父任务本身未被自动改动；
    - 父任务已归档或不存在时不报错、不输出提示；
    - 交付失败/回滚时不输出提示。
  - 同步更新 `docs/design/DESIGN.md` 第 8 节交付输出与任务取消的相关说明。

范围外：不自动变更父任务状态或自动归档父任务；不增加任何阻止交付或取消的限制条件；不执行全局 `npm run pack:install`。

## 完成条件

### Requirement: 最后一个活跃子任务归档时给出非阻断的父任务事实提示

#### Scenario: 交付或取消最后一个活跃子任务时输出父任务提示，且不自动修改父任务

- GIVEN 一个仍处于活跃状态（如 `draft` 或 `active`）的父任务名下有两个活跃子任务
- WHEN 先交付或取消第一个子任务，再交付或取消第二个（最后一个）子任务
- THEN 第一个子任务结束后不输出父任务收尾提示；第二个子任务成功归档后，命令输出包含该父任务的标题、ID 与当前状态提示，退出码为 0，且父任务文件本身未被自动修改或关闭。

#### Scenario: 无父任务、父任务已归档或操作未成功时不误报

- GIVEN 没有 `parent` 的任务、父任务已归档或不存在的子任务，以及交付被拒绝或撤回的场景
- WHEN 执行 `knit deliver` 或 `knit task cancel`
- THEN 均不输出父任务收尾提示，也不因父任务查找而报错或影响既有结果。

#### Scenario: 交付规范、独立审查与全量测试通过

- WHEN 检查 `assets/standards/delivery.md`、`docs/design/DESIGN.md`，并运行 `npm run typecheck`、`npm run build`、`npm run pack:check` 及全量 `npm test`（涉及交付模块与内置规范）且完成独立审查
- THEN 内置交付规范明确区分“已有覆盖授权时直接收尾父任务，无授权时再请示”，所有测试与独立审查全部通过。

## 待澄清

## 相关资料

- `src/application/delivery.ts`、`src/cli/deliver.ts`、`src/application/task-lifecycle.ts`、`src/cli/task.ts`
- `assets/standards/delivery.md`、`assets/standards/task-splitting.md`
- `test/deliver.test.mjs`、`test/task-lifecycle.test.mjs`
- `docs/design/DESIGN.md`

## 结果

交付或取消归档最后一个活跃子任务时，CLI 末行显示父任务标题、ID 和当前状态，父任务文件保持原值。已覆盖还有兄弟、父任务不可用、预览、拒绝和回滚时的输出。内置交付规范及现行设计已补齐父任务清单、完成条件和覆盖授权的核对。独立审查通过，实测含任务工作树手动合并、自动合并、冲突撤回及主检出提交失败。主会话验证了主检出在派发后新建兄弟任务时仍正确抑制提示。类型检查、构建、打包通过，宿主含跨卷全量 702/702，零失败、零跳过。
