---
id: k-ed779d423306
title: 支持并引导使用按需引用的领域规范
status: delivered
stage: null
verification: self
parent: null
dependsOn: []
priority: P2
createdAt: 2026-12-03T09:53:07.485Z
---

## 目标与范围

让大型多模块项目可以在 `.knit/standards/` 中维护「按需引用」的领域/模块规范：平时不自动注入，由任务在「相关资料」中点名后注入执行者系统提示，并在任务讨论与交付收尾形成“按需查规范 → 稳定约定回流沉淀”的闭环。

已定方案：

1. **区分显式 `stages: []` 与未声明 `stages`（不新增 frontmatter 字段）**
   - `src/domain/standards.ts` 保留 `title`、`stages` 两个 frontmatter 字段不变，解析结果区分“显式声明了 `stages: []`”与“缺少 `stages` 字段（或无开头声明）”。
   - `src/cli/project.ts` 的 `knit standards list` 按如下文案展示适用环节列：
     - 显式 `stages: []`：`按需引用`；
     - 未声明 `stages`（或无开头声明）：`没有声明适用的环节，仅在点名时注入`；
     - 开头声明格式有问题：保持现有 `开头声明有问题，不会注入：<原因>` 不变。
   - `stages: []` 仍不在任何环节自动注入，任务在「相关资料」点名时照常注入执行者系统提示。

2. **保持交接与主会话注入边界不变**
   - 派发执行者时沿用现有 `handoff.ts` 逻辑，按任务「相关资料」点名注入规范；
   - 主会话选中任务（`session-context.ts`）时不额外自动注入任务点名的按需规范，由主会话读 `task.md` 后按「相关资料」自行按需读取；
   - 不新增 `*.jsonl` 上下文清单或独立索引文件，以 `knit standards list`（路径、标题、适用环节、大小）作为规范索引。

3. **补齐内置规范、初始化模板与设计文档**
   - `assets/standards/discussion.md` 与 `assets/standards/task-writing.md`：补充引导——讨论或编写涉及特定业务/跨模块的任务时，先通过 `knit standards list` 查找适用的按需领域规范，有则列入「相关资料」，不把领域约定复制进 `task.md`；在长期规则处同时说明跨模块/业务线稳定约定可写成 `stages: []` 的按需规范。
   - `assets/standards/delivery.md`：在「收尾核对」补充轻量条件引导——完成新增独立业务能力、跨模块集成或改变了既有模块约定的任务时，收尾时主动问用户是否将稳定的领域约定沉淀为按需规范（`stages: []`）或更新已有领域规范；普通单点修复不提。
   - `assets/templates/tasks/bootstrap-standards.md`：同步第 33 行完成条件，使核对措辞同时覆盖 `没有声明适用的环节` 与 `不会注入`（避免改文案后漏检缺 `stages` 的情况）。
   - `docs/design/DESIGN.md`：在第 4 节「规范」说明 `stages: []` 的按需引用语义及 `knit standards list` 展示规则，并确认与第 5 节主会话/执行者交接说明一致。

范围外：
- 不改动 `handoff.ts` 的资料截取机制与 `session-context.ts` 的主会话注入范围；
- 全局安装（`npm run pack:install`）与 `knit upgrade` 不在本次范围内，交付后另行由用户决定。

## 完成条件

### Requirement: 区分显式按需规范与未声明适用环节

#### Scenario: `knit standards list` 正确区分 `stages: []`、未声明与格式错误

- GIVEN 项目 `.knit/standards/` 下分别存在显式声明 `stages: []` 的领域规范、未声明 `stages`（含无开头声明）的文件，以及开头声明有语法/类型错误的文件
- WHEN 运行 `knit standards list`
- THEN 显式 `stages: []` 的规范在适用环节列显示 `按需引用`
- AND 未声明 `stages` 的规范显示 `没有声明适用的环节，仅在点名时注入`
- AND 开头声明有问题的规范继续显示 `开头声明有问题，不会注入：<原因>`
- AND 上述规范均不在任何环节自动注入，其中无格式错误的规范在任务「相关资料」点名时仍正常注入执行者系统提示

### Requirement: 内置规范、模板与设计文档完整反映按需规范闭环

#### Scenario: 讨论、编写、交付规范与设计文档、初始化模板保持一致

- GIVEN 查阅 `assets/standards/discussion.md`、`assets/standards/task-writing.md`、`assets/standards/delivery.md`、`assets/templates/tasks/bootstrap-standards.md` 与 `docs/design/DESIGN.md`
- WHEN 核对按需领域规范的声明方式、讨论/编写时通过 `knit standards list` 选用、交付时条件询问沉淀回流、以及 `bootstrap-standards.md` 校验措辞
- THEN 上述文档均已按目标与范围更新，且未改动 `src/application/session-context.ts` 与 `src/application/handoff.ts` 的注入边界
- AND `npm run typecheck`、`npm run build`、`node --test test/standards.test.mjs test/context.test.mjs test/handoff.test.mjs` 与全量 `npm test` 全部通过

## 待澄清

## 相关资料

- `src/domain/standards.ts` — 核对 `Standard` 结构与 `parseStandard` 对 `stages` 的解析逻辑
- `src/cli/project.ts` — 核对 `knit standards list` 的 `stagesColumn` 展示逻辑
- `test/standards.test.mjs` — 核对并更新规范解析与 `knit standards list` 的断言覆盖
- `assets/standards/discussion.md` — 补充按需领域规范的选用与长期规则说明
- `assets/standards/task-writing.md` — 核对「相关资料」对按需领域规范的引用说明
- `assets/standards/delivery.md` — 补充复杂业务/模块约定变更后的收尾回流询问
- `assets/templates/tasks/bootstrap-standards.md` — 核对初始化开发规范任务中对 `knit standards list` 输出的验收条件
- `docs/design/DESIGN.md#4-规范` — 同步按需规范语义与 `knit standards list` 展示规则

## 结果

两个验收场景均已核实。`knit standards list` 区分显式 `stages: []`、缺少环节声明和格式错误。前两类在任务「相关资料」点名后进入执行者系统提示，主会话按任务引用自行读取。讨论、任务编写、交付规范、初始化模板及设计文档已同步。类型检查、构建和 39/39 项针对性测试通过。主会话用临时独立文件系统设置 KNIT_TEST_CROSS_DEVICE_DIR 后，在任务工作树运行全量 npm test，712/712 通过，0 失败、0 跳过。git diff --check 通过。
