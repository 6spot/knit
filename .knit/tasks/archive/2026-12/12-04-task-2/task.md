---
id: k-9dafe4398a29
title: 内置规范自动发现并新增通用工程规范
status: delivered
stage: null
verification: self
parent: null
dependsOn: []
priority: P2
createdAt: 2026-12-04T14:56:02.049Z
---

## 目标与范围

1. **内置规范改为目录自动发现**：移除 `src/domain/standards.ts` 中硬编码的 `BUILTIN_STANDARDS` 列表，改为与项目规范 `.knit/standards/` 一致的目录扫描机制（递归扫描安装包 `assets/standards/` 下的 `.md` 文件，按 POSIX 相对路径排序并以 `knit:standards/<相对路径>` 加载），以后增删内置规范无需再改源码注册。
2. **新增语言无关的通用内置工程规范**（`assets/standards/engineering.md`，标识 `knit:standards/engineering.md`，`stages: [implement, review]`）：沉淀 `pstack` 中跨语言通用的代码美学与工程底线，随安装包升级自动对所有项目生效；具体语言习惯、目录分层与测试组织仍留给各项目的 `.knit/standards/development.md`。自定义了默认环节名的项目可在任务「相关资料」中点名引用 `knit:standards/engineering.md`。
3. **补充讨论与执行中的实证分叉和可逆推进约定**：
   - 在 `assets/standards/discussion.md`「先查再问」新增一条：
     > 遇到决定方案走向的关键技术分叉，静态查证得不出定论但能用最小实验或临时原型直接验证时，在不污染正式工作区的前提下先跑出实测结果再给结论；只把产品方向和主观偏好留给用户决断。
   - 在 `assets/standards/discussion.md`「怎么问」末尾新增一条：
     > 讨论已经齐备时，把建任务、方案摘要和行动选择合并在同一轮请用户一次确认，减少碎步往返；已获授权推进后，不改变目标、权限、成本、不可逆后果和验收的内部细节直接按最简方案推进，在结果里交代选择和理由。
   - 在 `assets/templates/agents/implement.md` 第 4 条末尾补充一句：
     > 范围内且可逆的内部实现细节不中途卡住，直接按最简方案推进，并在报告里写明所选做法与理由。
4. **同步更新设计与测试**：更新 `docs/design/DESIGN.md` 第 4 节（内置规范改为目录自动发现、补入 `knit:standards/engineering.md` 及与项目规范的职责边界）与第 10 节（不再写死“四份内置规范”）；更新受内置规范列表和 `implement`/`review` 注入断言影响的测试，并补充自动发现机制的测试。

`assets/standards/engineering.md` 定稿建议正文：

```markdown
---
title: 工程规范
stages: [implement, review]
---

以下为跨语言通用的代码与工程底线；项目自身的语言习惯、目录分层与测试组织仍以项目规范为准。

## 设计与状态

- 先定数据形状再写逻辑：用清晰的数据结构、状态模型、查表或判别变体表达领域规则，不靠散落的分支和多个手动同步的布尔值拼凑；尽可能让非法状态无法被表达。
- 消费者体验优先于实现省事：把终端用户、API/CLI 调用方和后续维护者都当成用户，把接口形状、报错信息、状态反馈与边界细节做到位，不把内部复杂度转嫁给调用方。
- 融入新需求时避免层层外挂：先看如果从一开始就有这个需求，结构该长什么样，再在任务范围内收敛过去，而不是在旧逻辑外面不断打补丁。
- 共享状态先隔离再同步：多个并发方可能写入同一文件、状态对象或键时，优先拆分各自独立的写入目标、在读取处合并；只有在“单一共享写入点”是真实不变量时才加锁或串行化。
- 有副作用的操作考虑幂等与恢复：涉及重试、重启或半途失败的写入，基于当前真实状态而非“上次意图”推导动作；关键状态或文件写入保证半成品可识别或原子替换。

## 精简与读者负荷

- 先删后加，直接朝终态收敛：改造已有逻辑时先删死路径、冗余校验和多余转发，再在干净底座上新增；内部接口变更且无外部兼容要求时，在同一任务内迁完调用方并删除旧路径，不为维护过渡期平滑而引入一次性兼容垫片。
- 以读者认知负荷为尺：减少从问题到答案的调用层数，缩小可变状态的作用域（优先返回值而非修改入参，优先局部变量而非共享字段或全局状态，能推导的值不另存同步副本）；不新建单调用方包装函数、只有一种实现的抽象层或无逻辑增量的转发壳。
- 边界一次校验，内部信任数据：输入解析、校验、类型收窄和错误转换集中在系统边界（参数、配置、外部接口）做一次；核心逻辑尽量纯函数化并直接信任已校验的数据，不在内部层层重复判空或写超出需求的猜测性防御。
- 注释按来源区分：只保留解释外部依赖、平台或协议约束的注释；自家代码的反直觉行为或“别删/别改”类约束，优先靠改结构、命名、类型或测试消除，不靠长注释掩盖。

## 根因、验证与杠杆

- 修根因不遮症状：排障先复现并追到系统第一次出错的源头。只有当触发状态本身合法时，守卫才算修复；若该状态本不该出现，加判空、吞错或兜底重试只会掩盖真正缺陷，应修正产生该状态的地方并顺手排查同类模式。
- 测可观察行为，不绑内部实现：测试通过公开接口断言调用方能观察到的输出、状态与外部副作用；避免断言私有细节或用被测代码自己算预期值。好测试在行为破坏时必失败，仅改内部实现且行为不变时仍通过。
- 纯重构先锁行为：无行为变化的结构调整前，先确认已有测试或基线能锁定现有行为（仅编译或静态检查通过不算），再分步改结构并核对结果不变。
- 报数字先解释数字：报告或依据任何性能、耗时、资源或统计对比做决策前，先找出真实瓶颈并排除测偏（如跳过真实路径、命中缓存、只测局部忽略并发或冷启动噪声）。
- 非琐碎的重复工作先造最小杠杆：重复、易漏的批量修改或复杂核对，优先写最小可重跑脚本完成或验证，而不是手工逐处处理；脚本只解决当前问题，不做成框架。

## 审查清理

- 审查阶段在核验完成条件之余，留意本次改动新增的明显冗余（内部重复校验、遮盖症状的无效守卫、无必要兼容层、单调用方空壳转发、复述代码的注释）：具备写权限时顺手清理并重跑验证，只读审查时列为参考备注，不作为打回依据。
```

边界、范围外与延后：
- 不引入新的 `stages` 通配语法；自定义了默认环节名的项目若 `knit standards list` 提示 `流程里没有的环节`，属已知取舍，延后按实际需要再评估。
- 执行者不修改受保护的 `.knit/agents/implement.md` 和 `.knit/standards/development.md`；如本任务由外部执行者实施，主会话在收尾时按需同步本仓库 `.knit/agents/implement.md`。
- 不包含 `npm run pack:install` 全局安装（交付后另行授权执行）。

## 完成条件

- `src/domain/standards.ts` 不再硬编码 `BUILTIN_STANDARDS`；`loadStandards` 通过目录扫描自动发现 `assets/standards/` 下的 `.md` 文件并按 POSIX 相对路径排序加载（测试覆盖目录自动发现，增删文件无需改代码注册）。
- 新增 `assets/standards/engineering.md`（`stages: [implement, review]`），正文与上述约定一致。
- `assets/standards/discussion.md` 与 `assets/templates/agents/implement.md` 已按约定更新。
- `knit standards list`、执行者交接与主会话上下文在 `implement` 和 `review` 环节自动包含 `knit:standards/engineering.md`，在 `discuss` 和 `deliver` 环节不包含。
- `docs/design/DESIGN.md` 第 4 节与第 10 节已同步更新，无残留“四份内置规范”或与新边界矛盾的表述。
- 运行 `npm run typecheck`、`npm run build` 和全量 `npm test` 全部通过。

## 待澄清

无。

## 相关资料

- `src/domain/standards.ts` — 内置规范标识与按环节选取逻辑（移除 `BUILTIN_STANDARDS`）
- `src/application/project-config.ts` — `loadStandards` 改为目录自动发现内置规范
- `assets/standards/discussion.md` — 补充原型实证分叉与合并同轮确认/可逆推进约定
- `assets/templates/agents/implement.md` — 第 4 条补充可逆内部细节不中途卡住
- `docs/design/DESIGN.md#4-规范` — 更新内置规范发现机制、清单及与项目规范的职责边界
- `docs/design/DESIGN.md#10-用-knit-开发-knit` — 更新内置规范数量表述
- `test/standards.test.mjs` — 内置规范加载、自动发现与 `standards list` 测试
- `test/context.test.mjs` — 主会话按环节注入内置规范测试
- `test/init.test.mjs` — 初始化与内置规范元数据断言
- `test/handoff.test.mjs` — 执行者交接系统提示中的规范注入测试
- `test/bridge.test.mjs` — Pi 桥接上下文注入测试
- `test/host-hook.test.mjs` — 宿主钩子上下文注入测试

## 结果

已移除 BUILTIN_STANDARDS 硬编码，改为 loadStandards 递归扫描 assets/standards/ 自动发现内置规范；新增跨语言通用的内置工程规范 assets/standards/engineering.md（stages: [implement, review]）；更新 assets/standards/discussion.md、assets/templates/agents/implement.md（并同步 .knit/agents/implement.md）与 docs/design/DESIGN.md 第 4/10 节；补充目录自动发现测试并同步更新受影响测试。完成条件全部满足，验证：npm run typecheck、npm run build 通过；全量 npm test 通过（tests 731 / pass 721 / fail 0 / skipped 10）；node dist/cli/knit.js standards list 正确列出 knit:standards/engineering.md。
