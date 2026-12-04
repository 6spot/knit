---
id: k-5eeca19f8b42
title: 借鉴 pstack 精简增强内置规范与角色模板
status: delivered
stage: null
verification: self
parent: null
dependsOn: []
priority: P2
createdAt: 2026-12-04T14:30:53.189Z
---

## 目标与范围

借鉴 `pstack` 的四项轻量工程实践，精简增强 Knit 的内置规范与角色模板，减少无实证审查打回、返工空转、旧上下文锚定与规范文本膨胀；不改 CLI 代码、状态机、配置 schema 和设计文档。

本次改动以下 5 份内置规范与模板，并同步更新本仓库的 `.knit/agents/implement.md` 与 `.knit/agents/review.md`（由于这两个路径在 `.knit/workflow.yaml` 中受执行者写保护，本任务由主会话直接实施）：

1. **审查实证门槛**（`assets/templates/agents/review.md`，同步 `.knit/agents/review.md`）：
   - `结论` 中 `changes_requested` 改为：`存在破坏完成条件或引入实际缺陷的阻塞项，每条须给出复现命令与输出，或可核实的 \`文件:行号\` 逻辑反例，以及验收办法。未验证的推测、范围外的重构或风格偏好不构成打回依据。`
   - `报告` 要求中新增一条：`未验证的担忧、范围外问题或风格建议单列为参考备注，不计入阻塞项。`
2. **返工质疑隐含前提**（`assets/templates/agents/implement.md`，同步 `.knit/agents/implement.md`）：
   - 返工第二条改为：`上一轮没有修好的问题，先写出上次的改法为什么不行，再动手；同一问题连续两轮受阻时，先写明并直接验证共同依赖的前提假设，确认前提成立再改，前提不成立或超出需求范围就停下来报告。`
3. **规范与避坑清单防膨胀（结构化固化优先）**：
   - `assets/standards/discussion.md`「长期规则」新增一条：`能用类型、校验、Lint 或测试直接拦住的问题，优先改代码或测试，不再写进规范或避坑清单；只把机械手段拦不住的判断性约定写进文本。已被代码或测试兜底的旧条目及时清理。`
   - `assets/standards/delivery.md`「收尾核对」返工条目改为：`任务返工过时，汇报返工原因；能用类型、校验或测试直接拦住的优先建议补强代码或测试，拦不住的再问用户是否记入避坑清单。`
   - `assets/templates/tasks/bootstrap-standards.md` 第 24 行改为：`正文只写执行者做事时用得到、且编译器或现有校验拦不住的约定。依据是给用户核对用的，和来源、日期、写这份规范的经过一样，不写进文件。`
4. **返工卡壳/换方向时优先切新会话**：
   - `assets/standards/discussion.md`「谁来做」新增一条（同一规则只写此处）：`派发返工时，普通小修可沿用环节续聊；若连续返工卡壳或主会话裁决调整方向，派发时加上 \`--fresh\`（或工具参数 \`fresh: true\`）切全新会话，避免旧上下文锚定。`

范围外与延后：
- 不做全局安装（`npm run pack:install`），交付后按需另行授权执行。
- 本仓库现有 `.knit/standards/pitfalls.md` 的存量条目清理延后另做。

## 完成条件

- 上述 5 份内置规范与模板均已按约定更新，措辞简洁且同一规则无重复表述。
- `.knit/agents/implement.md` 与 `.knit/agents/review.md` 已与更新后的模板保持同步。
- 运行 `npm run typecheck`、`npm run build` 和全量 `npm test` 全部通过。

## 待澄清

无。

## 相关资料

- `assets/templates/agents/review.md` — 审查环节角色模板
- `assets/templates/agents/implement.md` — 实现环节角色模板
- `assets/standards/discussion.md` — 内置讨论规范
- `assets/standards/delivery.md` — 内置交付规范
- `assets/templates/tasks/bootstrap-standards.md` — 开发规范初始化任务模板
- `.knit/agents/review.md` — 本仓库审查角色文件
- `.knit/agents/implement.md` — 本仓库实现角色文件

## 结果

已借鉴 pstack 精简增强 5 份内置规范与角色模板（审查实证门槛、返工质疑隐含前提、规范结构化固化与清理引导、卡壳/换方向切 --fresh），并同步更新本仓库 .knit/agents/implement.md 与 .knit/agents/review.md。完成条件全部满足，验证：npm run typecheck、npm run build 通过；全量 npm test 通过（tests 730 / pass 720 / fail 0 / skipped 10）。
