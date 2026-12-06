# Knit 设计

本文是 Knit 现行的设计：保留什么、不做什么、长什么样。改设计时直接改对应的章节。

## 1. 要做的事

Knit 管一个项目的开发周期，只做五件事：

1. **任务**：把一件事写成需求和可验证的完成条件，记录做到哪一步、结果如何。
2. **规范**：保存项目的开发规范，按环节交给智能体。
3. **交接**：派执行者做某个环节时，只给它这个环节需要的内容。
4. **交付**：用户授权后，把任务归档；项目在 Git 仓库里时，再把这个任务的改动提交成一次提交。Git 不是必须的。
5. 在 Pi、Antigravity、WorkBuddy 和 Qoder 的**主会话**中提供项目上下文和 Knit 命令入口。

四条原则：

- 每个拒绝都给出一条能继续的做法。
- 一个事实只存一处。任务的事实在任务目录里，随仓库走，不另存本机数据库。
- 管理本仓库的 Knit 和正在被修改的 Knit 是两份。
- 任务状态没变时，每轮注入的内容逐字不变。

## 2. 目录布局

```
项目根/
  AGENTS.md                 项目自己的文件，Knit 不写入
  .pi/extensions/knit.ts    knit init --pi 生成的 Pi 桥接
  .qoder/                   knit init --qoder 生成的桌面主会话桥接
  .workbuddy/               knit init --workbuddy 生成的桌面主会话桥接
    settings.json           项目级钩子声明
    knit-hook.sh            为钩子准备 PATH 并启动安装版 knit
  .agents/plugins/knit/     knit init --agy 生成的 Antigravity 主会话插件
    plugin.json             插件名 knit
    hooks.json              主会话钩子
    rules/AGENTS.md         主会话使用 Knit 命令的说明
  .knit/
    config.json             交接字节上限、执行模式、Worktree 设置与运行目录保留天数
    workflow.yaml           流程：有哪些环节、顺序，各环节的模型、工具和角色文件，返工上限
    standards/              项目规范，一份一个文件，由项目自己写
    agents/                 角色文件，Knit 的模板：implement.md、review.md、repro.md、investigate.md
    tasks/
      <MM-DD-名称>/
        task.md             需求、状态和结果，人和程序都读它
        record.json         人不需要读的运行记录
        plan.md、design.md、research/  可选
      archive/<YYYY-MM>/    已交付或已取消的任务
    .runtime/               本机运行资料，不入库
      runs/<run-id>/        一次执行的交接内容、日志、报告原文和会话记录

Knit 用户目录/              缺省为用户主目录下的 .knit，可用 KNIT_HOME 替换
  worktrees/
    <项目目录名>-<摘要>/
      <任务目录名>/         执行者的 Git Worktree，分支 knit/<任务目录名>
```

Worktree 的项目目录名来自主检出的真实路径（解析符号链接之后），摘要是该路径的 SHA-256 前 8 位；任务目录名是 `.knit/tasks/` 下的目录名。位置和分支都按这两样计算，不写进任务记录。Worktree 放在项目之外，避免执行者同时加载主检出与 Worktree 的两份上级 `AGENTS.md`。用户主目录用 `os.homedir()` 取得，文件路径用 `node:path` 拼接。`KNIT_HOME` 是相对路径时，以主检出的真实路径为基准解析；Worktree 的位置始终使用绝对路径。

交付之前，任务资料和运行资料只有主检出里的一份；使用独立 Worktree 的任务交付时，按第 8.2 节确定归档检出，运行资料仍在主检出。主会话直接做的任务不建 Worktree。

任务状态保存在任务目录的 `task.md` 和 `record.json`。多个 Knit 进程同时写入项目避坑清单时，通过 `.knit/.runtime/locks/pitfalls.lock` 的 SQLite 文件锁依次写入。进程退出时锁会释放。

`config.json` 的字段都可省略，读取时会报告未知字段。新项目的模板显式写出以下缺省值。

```json
{
  "handoff": { "fileBytes": 16384, "totalBytes": 65536 },
  "run": { "mode": "auto" },
  "runtime": { "retainDays": 14 },
  "worktree": { "enabled": true, "setup": [], "setupTimeoutSeconds": null, "autoMerge": false }
}
```

`run.mode` 控制执行者的启动方式。缺省值 `"auto"` 在 Rex 中优先使用浮动窗格。设为 `"background"` 时，执行者在任何终端都直接在后台运行。其他值会使 `knit workflow validate --env`、`knit run start` 和 `knit deliver` 报告 `.knit/config.json` 的字段错误。窗格的启用条件见第 7.2 节。

`runtime.retainDays` 指定交付成功后保留运行目录、宿主会话状态和闲置任务锁的天数。字段缺省时保留 14 天，正整数按连续的 24 小时计算，`0` 或 `null` 关闭自动清理。负数、小数和其他类型会导致配置校验报错。运行目录按整棵目录树的修改时间判断是否超期；本次交付、活跃任务引用的运行目录和仍有存活进程的目录受保护，清理无需扫描历史归档。清理范围见第 8.2 节。

`worktree.enabled` 是布尔值，缺省 `true`。首次派发优先取工种的 `worktree`，省略时取项目设置。生效值为 `false` 时，新任务直接使用项目当前检出和当前分支，能读取其中未提交的文件。首次派发登记时将模式保存为 `record.json` 的 `worktreeEnabled`。返工、审查、交付和取消沿用该模式。

`worktree.autoMerge` 是布尔值，缺省 `false`。开着时，独立 Worktree 的任务交付成功后在主检出里合并进当前分支，并删除任务 Worktree 和分支；没有 Worktree 的任务和不在 Git 仓库里的项目不变。一次交付的授权同时覆盖合并和清理，规则见第 8 节。

`worktree.setup` 是可选的命令数组，数组中的每条命令必须是非空、非纯空白的字符串；空数组等同于不运行。写错时指出 `.knit/config.json` 的字段问题。模板中的准备命令数组为空，项目可按需填写。`worktree.setupTimeoutSeconds` 可选，正整数表示每条命令最多运行的秒数，缺省或 `null` 表示不限时。派发时的运行规则见第 7 节。

执行者的模型和返工上限是流程的设置，写在 `workflow.yaml` 里（第 6.1 节），不在这个文件里。

## 3. 任务资料

每个事实只存一处，两个文件的内容不重复：

- `task.md` 是需求、状态和结果唯一的存放处。人读它，程序也读它（解析状态和完成条件，把需求部分交给执行者）。它的写法要方便人读，所以里面不放编号、摘要、标记这类内容。
- `record.json` 只放人不需要读、程序需要的运行记录。

`knit upgrade` 保留整个任务目录，包括执行记录和归档。项目还没有任务时也可以升级，创建开发规范初始化任务的入口是第 4 节的 `knit init`。升级时各类项目文件的处理规则见第 10 节。

### 3.1 task.md

```markdown
---
id: k-19c962be9fb8
title: 交接只传需求部分
status: draft
stage: null
workflow: feature                # 任务所属工种
verification: self
parent: null
dependsOn: []
priority: P2
createdAt: 2026-11-14T13:36:56Z
---

## 目标与范围

## 完成条件

### Requirement: 名称
#### Scenario: 名称
- WHEN …
- THEN …

## 待澄清

## 相关资料

- `src/application/handoff.ts` — 拼交接内容的地方
- `docs/design/DESIGN.md#5-交接` — 本任务依据的设计

## 结果

交接改为只传需求部分，完成条件都已满足，测试全绿。

未验证：超出字节上限时的提示还没在真实模型上看过。
```

- 「结果」之前的正文是**需求部分**，交接只传这一段。
- 「完成条件」用 Requirement／Scenario 写法；`independent` 任务必须写场景。
- 「待澄清」用 `[blocking]`／`[assumed]`；有 `[blocking]` 时不能确认需求。
- 「相关资料」一行一个路径加理由，可以用 `#标题` 指到文件里的一节。路径一律相对项目根，本任务目录里的文件也写全路径。
- 「结果」在任务完成时写，是一段总结：做成了什么、完成条件是否都满足、怎么验证的；没满足或没验证的条件逐条点名。
- 「结果」里不放明细。改动文件清单记在 `record.json` 里，`knit task show` 和交付预览会列出来，提交之后以 Git 为准。提交号也不写进文件，`knit task show` 从 Git 记录里查；项目不在 Git 仓库里时没有提交号。

### 3.2 状态

`status` 和 `stage` 两个字段：

| `status` | 含义 | 怎样进入 |
| --- | --- | --- |
| `draft` | 需求在讨论 | 创建任务 |
| `ready` | 需求已确认，等待开始 | 用户确认后 `task ready` |
| `active` | 正在某个环节，`stage` 写这个环节的 id | 派发一个环节 |
| `done` | 已完成、待交付，「结果」已写 | 见第 8 节「完成」 |
| `delivered` | 已归档；项目在 Git 仓库里时也已提交 | `deliver` |
| `cancelled` | 已取消 | `task cancel` |

主会话直接完成任务时，用 `task close` 写下结果，从 `ready` 进入 `done`，同时登记改动文件。交付前发现漏登记的文件时，可运行 `knit task close <id> --paths <path...>` 补录。任务必须为 `done`，需求摘要须与确认时一致，且所有执行均已结束。补录只接受非空的项目相对路径，去重、排序后合入 `record.changedPaths`。首次完成任务时登记的路径也须非空。改总结直接编辑 `task.md` 的「结果」。

活跃任务列表、任务详情和会话上下文按需求正文显示草稿的齐备程度。目标与范围或完成条件为空、有 `[blocking]` 项、场景写法有误，或独立审查缺少合法场景时，显示 `draft（待完善）`，详情和上下文列出缺项。其余草稿显示 `draft（待确认）`，详情和上下文提示用户确认，给出确认命令，并在有 `[assumed]` 项时列出数量。这些提示只用于展示。

需求确认之后又改了需求部分，任务回到 `draft`，齐备提示后附「确认后改过需求」，要重新确认。

### 3.3 record.json

入库，不进任何上下文，不重复 `task.md` 里的内容。字段：

| 字段 | 内容 |
| --- | --- |
| `runs` | 每次执行的编号、环节、起止时间、结论、失败原因、当时需求部分的摘要、改动文件、会话文件位置、原生恢复标识 `resumeId` 和可选的续聊阻断标记 `resumeBlocked` |
| `confirmedDigest` | 需求确认时需求部分的摘要；与当前不一致就视为回到 `draft` |
| `worktreeEnabled` | 可选布尔值；首次派发时固定该任务使用独立 Worktree（`true`）或项目当前检出（`false`） |
| `changedPaths` | 主会话直接做或用 `--paths` 补录的改动文件 |
| `authorization` | 交付时用户同意交付的依据或原话 |

- 每个环节进入过几次从 `runs` 里数，不另存。
- 结束时间为空的执行是正在跑的。任务有执行者在跑时，`task ready`、`task close` 和 `task cancel` 均拒绝操作，须等执行结束或先用 `run cancel` 取消执行。
- 需求改过并重新确认之后，以前的执行不再算数：从第一个环节重新开始，进入次数从头数，审查通过的记录要重新取得。
- 一次执行结束后，它的事实只记在 `runs` 里。`.runtime/runs/<run-id>/` 是本机的运行资料，不入库：里面留着交接内容、日志、报告原文、派发前后的工作区记录和会话记录，`runs` 中的 `sessionFile` 定位会话记录，`resumeId` 用于下次恢复。Pi 保存核验过的原生 JSONL 路径，Antigravity 保存原生 conversation ID。没有恢复标识时写入 `null`。
- 结算时有有效用量的执行在 `runs[].usage` 中按 `provider`、`model` 保存本轮 token 及费用。缺少有效用量的运行省略该字段。Pi 和 Antigravity 窗格续聊用本轮开始时的转录字节位置取增量。Antigravity 后台读取本次运行的 `session/agy.jsonl`，同一步的 `DONE` 只计一次，只有累计回执时采用该对话末次有效的 `result.usage`。
- 派发前快照无法读取、执行者提交了改动、修改了受保护文件或执行清理失败时，结算写入 `resumeBlocked: true`，阻断续聊。正常结束和普通失败均省略此字段。
- 审查结论随仓库走，换机器不需要重建。

## 4. 规范

- 内置讨论规范按宿主指引委派。Pi 和 Antigravity 可派发外部执行者，WorkBuddy 和 Qoder 使用宿主自身工具与原生子 Agent。
- Knit 递归扫描安装包 `assets/standards/` 下的 `.md` 文件自动加载内置规范，按 POSIX 相对路径排序，标识为 `knit:standards/<相对路径>`（当前包括 `delivery.md`、`discussion.md`、`engineering.md`、`task-splitting.md` 和 `task-writing.md`）。增删内置规范文件无需修改源码注册，升级安装包后下次读取即生效。
- 内置规范和角色模板随安装包进入每个项目，涵盖任务讨论、拆分、编写、交付以及跨语言通用的工程精简底线（`knit:standards/engineering.md`，声明 `stages: [implement, review]`；自定义了默认环节名的项目可在任务「相关资料」中点名引用）。具体语言习惯、代码怎么分层、测试怎么组织、哪些改动要独立审查或单独授权，由项目写在自己的 `.knit/standards/` 和 `AGENTS.md` 里。项目规范按自己的项目路径加载，同名文件也各自独立。需要调整内置规范时直接改内置文本。
- 项目可在自己的规范中调整提问数量、提交文案语言等团队约定。任务状态、交付授权、受保护文件和报告字段仍由对应操作的代码核验。
- 项目自己的开发规范由一个初始化任务带着写。`knit init` 运行时项目里一个任务都没有（归档的也算）就建这个任务：标题「完善项目的开发规范」，目录名里的名称 `bootstrap-standards`，状态 `draft`，验证方式 `self`，优先级 `P1`，正文是模板 `assets/templates/tasks/bootstrap-standards.md`。它只做一件事：照代码现在的做法（尚无业务源码时按已锁定设计与用户拍板的工程基线写最小护栏）写出 `.knit/standards/development.md`，避免与 `AGENTS.md`、内置 `engineering.md` 及设计文档明细重复，用户看过、同意后保存。这个任务不自动选中，不自动确认，不派给执行者，由主会话和用户一起做；`knit init` 的输出在最后一行给出它的标题、id 和路径。项目里已经有任务时不建，所以重复运行 `knit init` 不会多建，已经在用 Knit 的项目也不会收到；没有关掉它的选项。
- 项目规范保存在 `.knit/standards/` 下，支持嵌套目录。普通规范在 Markdown 开头声明适用的环节。

  ```markdown
  ---
  title: 开发规范
  stages: [implement, review]
  ---
  ```

- 规范文件会原样进入智能体的上下文，所以只写智能体做事时要用到的内容。来源、日期、编号、制定经过不写进文件，写在提交说明里。开头声明了 `title`，正文不再加一行重复的标题。
- 环节名用 `workflow.yaml` 里的 id，另有两个固定的：`discuss`（主会话讨论需求）和 `deliver`（主会话收尾）。
- 普通规范按 `stages` 自动选取。跨模块或业务线的稳定约定可声明 `stages: []`，供任务按需引用。显式空列表和未声明 `stages` 的普通规范都只在任务「相关资料」点名时注入执行者系统提示。任务可以用资源标识或项目路径点名整份规范。主会话选中任务后，按 `task.md` 的「相关资料」自行读取按需规范。
- `knit standards list` 列出路径、标题、适用环节和正文的 UTF-8 大小。普通规范显式声明 `stages: []` 时，适用环节列显示「按需引用」。未声明 `stages`（含无开头声明）时显示「没有声明适用的环节，仅在点名时注入」。开头声明格式错误时显示「开头声明有问题，不会注入：<原因>」。非空环节列表照常列出，并标出流程里没有的环节。正文小于 1024 字节时以 B 计，从 1024 字节起以 KB 计，保留一位小数。
- 项目避坑清单固定为 `.knit/standards/pitfalls.md`。二级标题 `## 通用` 适用于所有环节，`## discuss`、`## implement, review` 等标题用环节 id 指定适用范围。三级标题是条目名称。`knit standards pitfalls <环节>`、主会话上下文和执行者交接都只选通用区及包含该环节的非空分区，保持文件中的顺序。任务点名清单或其中某节时也按当前环节选取。
- 记录经验前查看适用分区，已有同一经验时沿用原标题。`knit standards record --section <分区> --title <标题> --body <正文>` 补充已有条目或创建新条目，首次记录会建立文件。
- 同一条规则只写一处：项目通用说明留在 `AGENTS.md`，需要按环节选取或由任务按需引用的规范写在 `.knit/standards/`。
- 不确定是否该成为长期规则的，当场问用户；不设候选文件和审阅回执。

## 5. 交接

### 5.1 给谁什么

| 接收方 | 收到的内容 |
| --- | --- |
| 主会话 | `discuss` 的普通规范，通用及当前环节的避坑条目。选中任务时追加任务标题、状态、下一步和当前环节的补充规范。Pi 将普通讨论规范放入系统段，动态块按当前分支可见的内容增量追加。钩子宿主首轮完整注入，之后按块更新 |
| 使用全新会话的环节执行者 | 需求部分；「相关资料」点名的文件或章节；`plan.md`（如有）；主会话本轮修改指令（如有）；上一批每位执行者的报告或失败原因；本执行器上一次进入本环节的报告（如有）；适用本环节的规范；本环节的角色文件 |
| 恢复原会话的环节执行者 | 主会话本轮修改指令、上一批每位执行者的报告路径与结论或失败原因、本轮执行规则和报告格式。环节未授予 `read` 时，在交接字节上限内同时附上审查报告原文 |

- 不传：「结果」、`record.json`、其它任务、没有点名的 `design.md` 和研究资料。
- 分块的单位有两级：任务本身按拆分规范保持小；大文档用 `#标题` 只取一节。
- 交接按 UTF-8 字节计，默认单文件 16KB、合计 64KB。角色文件、适用规范、需求部分和主会话修改指令全文给出。剩余预算依次分给上一批各成员的报告、Worktree 补丁、本执行器上次的报告、本任务的 `plan.md` 和点名资料。同类按原顺序分配，第一条消息的展示顺序见 5.2。
- `tools` 省略、为 `all` 或含 `read` 时，普通点名资料只内联不超过 `min(8192, handoff.fileBytes)` 字节的 `.md` 文件或 `路径#标题` 章节。其他整文件给出路径。整文件按磁盘大小预检，章节按提取内容计。没有 `read` 时，所有点名文件和章节都沿用配置上限，超限提示说明无法自行读取，需调整 `handoff` 预算或精简资料。本任务的 `plan.md` 和历史报告沿用配置上限。
- 执行者像普通智能体一样读取项目的 `AGENTS.md`。环节的 `tools` 显式列出能力且没有 `external` 时，关闭扩展、技能和 MCP 的自动发现。
- 适用 `discuss` 的普通规范不依赖任务选择。读取主会话上下文不创建任务或执行记录。选中 `draft` 时，任务部分只提供任务信息；其他状态按环节补充规范：`ready`、`active` 是正在跑的那次执行的环节，没有在跑的就是下一步要做的环节，所以主会话直接做某个环节时也收到该环节的规范；环节都做完、等主会话核对和 `task close` 时，以及 `done`，补充 `deliver`（不再提供开发规范）；`delivered`、`cancelled` 不补充环节规范，讨论规范仍在。
- 普通规范按资源标识或项目路径去重。避坑清单只出现一次，按当前任务环节选区。无选中任务、草稿和已归档任务按 `discuss` 选区。

### 5.2 放在哪里

- 完整交接保存在执行目录的 `system.md` 和 `message.md`。选中原生续聊时，客户端接收 `resume-message.md` 的增量消息。
- 完整交接中，角色文件和规范放在系统提示里；需求部分、主会话裁决（`<main-instruction>`）、点名的资料、`plan.md`、上一批各成员的报告和本执行器上一次的报告放在第一条消息里。
- 声明 `report.verdict` 的环节在 `message.md` 和续聊的 `resume-message.md` 中都收到 `<worktree-changes>`。它列出准备命令完成后 Worktree 的 `git diff --stat HEAD` 和最多 200 个未忽略的未跟踪文件，超出时在清单末尾注明文件总数。在项目当前检出审查时，摘要与补丁只列任务已登记的路径。补丁保留一行上下文，最多 8192 字节，同时受 `handoff.fileBytes` 限制。加上补丁后的完整交接（续聊时为本轮增量消息）在 `handoff.totalBytes` 内才附上正文。超限时保留摘要和 `git diff HEAD` 提示。工作区干净时省略整块。
- 摘要同时扫描补丁新增行和未跟踪文件，跳过 `.md`。发现疑似跳过测试或屏蔽静态检查的标记时，按 `文件:行号 标记` 列出前 10 条，超出时注明总数。省略补丁时仍保留提示，供审查者判断是否合理。
- 审查报告正文以 `## Attention` 收尾，在结论 JSON 之前列出 1–3 条风险、边界取舍或未覆盖范围。确无风险写“无”。Pi 的审查唤醒通知从本轮报告摘出最多两条，合成一行 `留意：`；没有可摘录项时省略。
- 仓库资料（不在 `.knit/tasks/` 下的点名资料）从任务的执行目录读，仍给项目内的相对路径；执行者按路径读到的就是附上的那一份。文件里的章节仍用 `路径#标题` 点名。
- `.knit/tasks/` 下的点名资料（本任务的，和别的任务的，例如主任务的设计）、`task.md` 的需求部分、`plan.md` 和各次报告从主检出读，块上的路径给主检出里的绝对路径，章节路径保留 `#标题`。有 `read` 权限的执行者可以按绝对路径读取当前资料。
- 第一条消息由 Knit 生成一段工作位置说明：执行者在首次派发选定的检出里工作，任务目录和以前的报告在主检出，只读、不要改；同时给出 Worktree、主检出和任务目录的位置。这段不写进角色文件，也不改变资料的字节预算；相同输入得到逐字相同的输出。
- 内置规范从安装包读取。角色文件、项目规范和避坑分区从主检出读取。系统提示先给角色，再给内置和项目规范，各来源内按路径排序。
- Pi 主会话的 `sections.knit` 只放普通讨论规范。`before_agent_start` 将有变化的任务状态、环节补充规范和避坑分区合为一条隐藏的 `knit.context` 自定义消息，追加到本轮输入末尾。有工具结果的 `turn_end` 在下一拍前同样检查变化，保留边界已有条目。补充规范或避坑分区清空时，消息明确提示旧条目已失效。两处都沿用当前运行，无需唤醒模型。
- Knit 派发的 Pi 执行者从环节交接取得规范，即使开放扩展发现，也会跳过 Knit 主会话桥接的初始化。Antigravity 从项目插件加载命令说明，在 `SessionStart` 和 `PreInvocation` 通过 `PATH` 上的 `knit hook agy <事件>` 读取上下文，内容变化时由 `injectSteps` 注入系统消息。`PreToolUse` 订阅 `run_command`，为 `knit context --use/--unuse` 和 `knit task new` 绑定会话，为 `knit run start` 和 `knit workflow validate --env` 提供宿主默认执行者。宿主环境中的 `KNIT_SESSION_AGENT` 缺失或为空且命令未显式指定时，钩子为派发和环境预检补上 `KNIT_SESSION_AGENT="${KNIT_SESSION_AGENT:-antigravity}"`。插件直接使用钩子和 CLI，无需 MCP 服务。
- WorkBuddy 在受信任的工作区加载 `.workbuddy/settings.json`。`SessionStart` 与 `UserPromptSubmit` 通过 `hookSpecificOutput.additionalContext` 注入上下文，首轮另附桌面主会话指引。启动事件缺少 `cwd` 时依次取 `CODEBUDDY_PROJECT_DIR`、`CLAUDE_PROJECT_DIR` 和钩子进程工作目录。
- Qoder 仅在默认主 Agent（`agent:default`）加载项目级 `.qoder/settings.json`。`SessionStart` 和 `UserPromptSubmit` 返回对应的 `hookEventName` 和 `additionalContext`。优先取事件的 `cwd`，缺省时依次取 `QODER_PROJECT_DIR`、`CLAUDE_PROJECT_DIR` 和进程工作目录。
- WorkBuddy 和 Qoder 选中 `ready` 或 `active` 任务且下一步需要派发环节时，状态块提示使用当前宿主自身工具与原生子 Agent 完成该环节，再运行 `knit task close <id> --result <总结>`。`independent` 任务缺少有效的 Knit 审查通过记录时，提示在原生独立检查通过后用 `--reason` 写明检查说明。待裁决时先列出批次各成员的报告，再由主会话汇总，交给原生子 Agent 处理。Antigravity 和普通 CLI 提示 `knit run start <id>`。Pi 主会话按状态提示 `knit_task`、`knit_run` 或 `knit_deliver`。
- 钩子宿主按项目、宿主和原生会话标识分别保存任务选择，以及普通讨论规范、当前环节补充规范、适用避坑分区、任务状态和宿主指引的摘要。首轮注入全部适用内容；之后只发送变化的规范或指引块，并带上最新任务状态。任务状态单独变化时只发状态；内容未变或不在 Knit 项目时不注入。避坑分区变更不触发普通规范重发。
- WorkBuddy 的 `PreToolUse` 只订阅 `Bash`。`knit context --use`、`--unuse` 与 `knit task new` 通过 `updatedInput.command` 取得 `KNIT_HOST=workbuddy` 和当前会话标识。`updatedInput` 保留原始 `tool_input` 中除 `command` 外的全部字段。`knit run start` 直接返回 `permissionDecision: deny` 并提示改用 WorkBuddy 原生工具与子 Agent（或在外部终端/Pi/Antigravity 中派发）。
- Qoder 的 `PreToolUse` 只订阅 `Bash`。选择、取消选择和建草稿的命令带上 `KNIT_HOST=qoder` 与 `KNIT_HOST_SESSION`。Qoder 用 `updatedInput` 整对象替换 `tool_input`，因此返回改写后的 `command` 及其余全部原始字段。`knit run start` 返回 `permissionDecision: deny`，提示改用原生子 Agent 或在外部终端派发。直接放行时 stdout 为空。
- 规范不写进角色文件：角色文件是 Knit 的模板，升级时会重新生成。

Pi 压缩会话时保留系统提示，把旧消息压成摘要。执行者从系统提示持续取得环节规范。主会话从完整分支的最新 `knit.selection` 读取任务选择，从模型仍可见的 `knit.context` 消息归并各块摘要。恢复或切换分支时，`before_agent_start` 和有工具结果的 `turn_end` 都按该分支已提供的动态块计算差量。若 Pi 在工具边界之后、下一次请求之前自动压缩，`context_with_system` 在压缩后的首个请求末尾补齐缺块。桥接用 `pi.appendEntry` 将这条补充消息和它相对压缩摘要的位置记为当前分支的 `knit.compaction-context` 扩展条目。后续请求和会话重开时都在原位置投影同一条消息，新的状态变化继续追加到末尾。再次压缩后以新的压缩条目为准。

另外两个工具的做法：

| | 执行者 | 主会话 |
| --- | --- | --- |
| Trellis | 拼进派给子 Agent 的那条任务消息：角色说明、规范正文、需求、任务 | 在 Pi 上放进系统提示；在走 hook 的客户端上只给精简状态 |
| OpenSpec | 不区分执行者 | 智能体调用 `openspec instructions`，规则作为命令输出回到对话里 |

两者都不把规范写进角色文件。

## 6. 流程与角色文件

### 6.1 流程

流程可以配置，文件是 `.knit/workflow.yaml`，格式：

```yaml
version: 1
model: provider/模型          # Pi 环节的流程缺省
thinking: high               # Pi 环节的流程缺省
maxRepairRounds: 5            # 返工上限，不写是 5
defaultWorkflow: feature
stages:
  repro:
    name: 复现
    prompt: .knit/agents/repro.md
    tools: [read, write, exec, external]
    report:
      verdict: [reproduced, not_reproduced, blocked]
    onVerdict:
      not_reproduced: deliver
      blocked: repro
  investigate:
    name: 调研
    prompt: .knit/agents/investigate.md
    tools: [read, exec, external]
  implement:
    name: 实现
    prompt: .knit/agents/implement.md
    resume: true
    tools: [read, write, exec]
  review:
    name: 审查
    prompt: .knit/agents/review.md
    resume: true
    tools: [read, exec]
    executors:
      - id: pi-review
        agent: pi
      - id: agy-review
        agent: antigravity
        model: gemini-3.8-flash-low
    report:
      verdict: [pass, changes_requested, blocked]
    onVerdict:
      changes_requested: implement
      blocked: review
workflows:
  feature:
    name: 功能开发
    stages: [implement, review]
  bugfix:
    name: 缺陷修复
    stages: [repro, implement, review]
  refactor:
    name: 结构重构
    stages: [implement, review]
  investigate:
    name: 只读调研
    worktree: false
    stages: [investigate]
```

- 两头固定：讨论（需求确认之前）和收尾（交付），都在主会话里。顶层 `stages` 定义原子环节，各工种的 `stages` 按执行顺序引用环节 ID，同一工种内的引用必须唯一。`stages` 和 `workflows` 都是非空映射，键使用环节 ID 格式，禁止占用 `discuss` 和 `deliver`。工种可以声明名称、说明和 Worktree 设置。只有一个工种时可省略 `defaultWorkflow`。模板中的实现和审查都显式开启 `resume: true`。审查角色先用改动摘要和实现报告的证据逐项核验，优先运行定向测试。需求或项目规范指定全量验证，或改动涉及跨模块行为、高风险路径时，运行全量测试。普通审查建议使用 `high`，高风险改动可用 `max`。
- 环节的 `agent` 接受 `pi` 和 `antigravity`。省略时取派发入口的客户端。Pi 桥接传入 `pi`，其他调用方可通过 `KNIT_SESSION_AGENT` 传入客户端。普通终端缺省为 `pi`。执行记录写入实际 `agent`。`run status`、`run wait` 和 Pi 的续跑通知显示实际 Agent。
- Pi 模型写成 `provider/模型`，依次取本次 `--model`、环节、流程顶层、主会话。四处都没有模型时拒绝派发。思考等级按相同顺序取本次 `--thinking`、环节、流程顶层、主会话，允许 `off`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`。有值时传给 Pi 的 `--thinking`，Pi 按模型能力收窄。省略时由 Pi 取缺省。
- Antigravity 模型使用 `agy` 自己的 ID。模型和思考等级依次取本次命令行覆盖和环节值。思考等级允许 `low`、`medium`、`high`、`xhigh`、`max`，传给 `--effort`。缺省参数由 CLI 决定。`knit workflow validate` 给出显式配置的错误行号。省略 `agent` 时，模型格式和思考等级还要在派发时按实际客户端核对。
- Pi 桥接把 `ctx.model.provider`、`ctx.model.id` 和 `ctx.thinkingLevel` 放进子进程的 `PI_PROVIDER`、`PI_MODEL`、`PI_REASONING_LEVEL`，Pi 的 bash 工具也会注入这些变量。`knit workflow show` 显示各环节的 `resume` 值和首次之后最多再进入的次数。省略 `agent` 时，模型与思考等级的缺省来源随派发入口显示。主会话和命令行覆盖值在派发时取用。
- 返工上限写在顶层的 `maxRepairRounds`，不写是 5。
- 每个环节可以写：`name`、`description`、`agent`、`model`、`thinking`、`prompt`（角色文件）、`resume`（允许返工时续聊，默认 `false`）、`tools`（能力：`read`、`write`、`exec`、`external`、`network`）、`report`（额外的报告字段）、`onVerdict`（按结论跳到哪个环节）、`maxVisits`（第一次之后最多再进入几次，`null` 是不设上限）。
- `executors` 是非空列表。使用列表时，把 `agent`、`model`、`thinking` 写在成员上。各成员的 `prompt` 缺省沿用环节角色文件。`id` 在环节内唯一，省略时按顺序取 `executor-1`、`executor-2` 等。命令行的模型或思考等级覆盖对每位成员生效。
- 有两位及以上执行器时，必须显式列出 `tools` 并排除 `write`。上例中的审查者分别验证同一份 Worktree，报告单独保存。单执行器可以继续使用原有环节字段。
- `report.verdict` 枚举包含 `pass` 的环节是独立审查门禁。`bugfix` 的复现环节在所有验证方式下执行，`not_reproduced` 直接收尾。跳转目标须属于该工种或为 `deliver`。配置 `onVerdict` 时，`report.verdict` 须为枚举，每个跳转键须出自该枚举。
- 文件手工改，`knit workflow validate` 校验并给出行号。没有 `add`／`remove`／`move`／`set-*` 这些修改子命令，也没有 `knit_workflow` 工具。
- 文件有错时，拒绝派发新的执行并指出哪一行。
- 单执行器按最近一次正常结束的执行推导下一步。其结论命中 `onVerdict` 时转到指定环节，否则顺序前进。首次派发进入第一个适用环节，最后一个环节之后交回主会话 `task close`。单执行器失败可以原地重试。并行批次在全部成员结束后按第 7.1 节处理。
- `self`／`none` 的任务不进审查环节，其余环节做完后由主会话核对并 `task close`。
- 进入次数：任务从别的环节来到一个环节算进入一次；单执行器失败重派、`blocked` 后留在原环节均不增加进入次数。每个已结束的并行批次算一次进入。`maxVisits` 是第一次之后还能再进入几次，不写时用顶层的 `maxRepairRounds`；写 `null` 是不设上限。一个回退环上每个环节都写了 `null` 时返工停不下来，`knit workflow validate` 报错。

### 6.2 角色文件

- 角色文件是 Knit 的模板，随 Knit 发布。默认四份：`implement.md`（实现）、`review.md`（审查）、`repro.md`（复现）和 `investigate.md`（只读调研）。内容是这个角色在 Knit 里怎么工作：职责、做事的顺序、报告怎么写、返工时怎么回应上一轮的问题（第 7.1 节）。
- 它和项目规范无关。项目自己的要求写在 `.knit/standards/`，不写进角色文件。`knit upgrade` 保留已有角色文件，补齐缺失模板。
- 项目在流程里加了自己的环节时，自己写那个环节的角色文件。
- 对所有环节都成立的硬规则由程序给，不写在角色文件里：不能提交、不能改受保护的路径、报告的格式。
- 位置：只有 `.knit/agents/` 这一份，由 `workflow.yaml` 的 `prompt` 指向。`knit init` 不往 `.pi/agents/` 或其它客户端的目录里生成：以后接入别的客户端时，各客户端共用这一份，由 Knit 拼进交接内容。
- Trellis 的做法相同：角色文件由初始化生成，规范目录初始化时只给待填写的骨架。

## 7. 执行

Knit 为 Pi 和 Antigravity 提供共用执行入口：

| Knit 共用流程 | 客户端适配器 |
| --- | --- |
| `startRun`／`prepareRun`：派发检查、Worktree、交接、准备命令、快照与后台进程登记 | 从主会话提供模型与思考等级的回退值，不覆盖流程和命令行设置 |
| `executeRun`／`runInPane`：在 Worktree 执行、开关 Rex 窗格、等待启动与后台回退、执行结算 | 提供交互客户端启动命令，或创建后台会话；映射启动参数、工具能力和权限 |
| `runAgentSession`：启动检查、保存报告、校验字段、原会话补报一次、停止客户端 | `AgentSession` 提供启动失败原因、每轮的报告或失败原因、原生会话文件，以及在原会话发消息和停止的操作 |
| `run-process`／`cancelRun`／`waitRun`：进程身份、窗格客户端登记、子进程停止、取消结算与等待记录（`waitRun` 轮询可按短退避或显式间隔参数化，兼顾生产低占用与测试快速响应；`stopProcesses` 生产默认 5 秒宽限期，测试可注入更短值） | 从 RPC 或交互事件采集结果；Pi 窗格暂停后保留原会话，继续输入才交回本轮结果 |

Pi 和 Antigravity 按 Agent 名在 `src/adapters/agents.ts` 登记。派发读取主会话客户端的缺省值，检查所选执行者的隔离条件。执行和结算按记录里的 Agent 找到适配器。接口在 `src/contracts/agent.ts`。Pi 和 Antigravity 的后台 worker 与窗格客户端都调用 `runAgentSession`，该函数保存与校验报告，必要时在原会话补报一次。窗格先发布 `outcome.json` 再停止客户端，后台 worker 收到后调用 `finishRun` 入账。原 Pi 主会话的等待链路在结算后投递结果，触发新一轮。

- 默认情况下，执行者在任务自己的 Worktree 和 `knit/<任务目录名>` 分支里执行，主检出不变。同一任务一次派发一个环节。多执行器共用一份派发前快照和一个 `batchId`，每位成员有自己的执行 id、后台进程和报告目录。不同任务可以同时派发，各自结束时桥接各发一条通知。主会话直接做的任务不建 Worktree。
- 各任务只写自己的 `task.md` 和 `record.json`，写入时仍核对版本；运行资料在各自的 `.knit/.runtime/runs/<执行 id>/` 里。`knit run status`、`knit run wait` 和 `knit run cancel` 只针对指定任务，取消一个任务的执行不影响其它任务。会改同一批文件的任务用 `dependsOn` 排先后，合并冲突由交付处理。
- 单执行器和并行批次共用 `.knit/.runtime/<任务 id>.lock`。派发先确认任务存在、任务 ID 可用作锁文件名且目录在 Git 仓库内。若锁已被占用，立即提示稍后重试。取得锁后重新读取任务，检查状态和依赖，选择环节，准备 Worktree 和交接，登记执行并启动后台进程。执行已登记、`worker.json` 尚未发布且任务仍持锁时，状态显示「正在启动」，等待和取消命令会等待进程登记或锁释放。结算写回时每次最多等锁 5 秒，取得锁后重新读取任务。遇到版本冲突时重新读取并重试，结算总共最多尝试三次。
- 首次派发按照任务的工种选择环节及 Worktree 策略（第 2 节）。独立 Worktree 模式下，第一次派发时，非交接的派发条件通过之后、读取交接资料之前，从主检出当时的 `HEAD` 建 Worktree；主检出没提交的改动和被忽略的目录（如 `node_modules`）不会带过去。返工、审查复用同一个 Worktree，复用前核对当前分支。分支切偏或处于 detached HEAD 时，派发返回恢复到任务分支的命令。目录不在而任务分支还在时，先 `git worktree prune`，再按原分支检出。Worktree 的 Git 元数据目录保存准备命令列表的 SHA-256 摘要。新建、重建、缺少完成标记或命令列表变化时，派发重新运行准备命令。不自动合并或清理。
- Knit 读取的流程、项目规范、配置、角色文件、任务目录和运行资料来自主检出。`knit run start`、`knit run status` 和每轮任务状态在 Worktree 存在时都显示它的位置和分支；任务状态不变时这一行逐字不变。
- 在项目当前检出执行时，跳过 Worktree 创建和准备命令。主会话补改动、审查和交付均沿用任务的执行目录。
- 后台 Pi 使用 `--mode rpc`，后台 `agy` 使用双向 stream JSON。`knit run start` 在准备命令完成并派发执行者后返回。自动模式在 Rex 中优先使用原生交互窗格（第 7.2 节）。
- 执行者能用哪些工具，由环节的 `tools` 决定。Pi 后台 RPC 和 Rex 窗格都在启动 Pi 时设置 `KNIT_PI_EXECUTOR=1`。桥接入口读到该值就返回，跳过三个主会话工具及全部钩子的注册。`tools` 包含 `external`、写 `all` 或省略时，Pi 仍可发现其他扩展。
- 结束时对比执行目录的前后两份快照，用完整差异检查 `HEAD` 和受保护的文件。独立 Worktree 按这次差异登记改动。项目当前检出只登记本轮报告 `changedPaths` 列出且快照确认有变化的具体文件，省略清单或写 `[]` 时登记零个文件。两种模式都将结果写入主检出 `record.json` 的 `runs[].changedPaths`，任务目录留到交付时整目录处理。
- 派发执行者要求项目在 Git 仓库里：改动文件是靠 Git 列出文件对比出来的，执行者有没有提交也靠它判断。不在 Git 仓库里的项目，任务由主会话直接做，照样可以确认、完成和交付。要让这类项目也能派发，得另外定怎么列出要对比的文件、跳过哪些目录；现在不做。
- 执行者不能提交：结束时执行目录的 `HEAD` 变了，本次执行记为失败。
- 执行者不能改 `.knit/standards/`、`.knit/workflow.yaml`、`.knit/config.json` 和流程用到的角色文件：检查执行目录里的那一份，改了，本次执行记为失败。
- 派发前先检查：需求已确认、依赖的任务都已交付并合并、这个任务没有还没结束的执行、能按第 6.1 节的先后取到合法模型名和思考等级、仓库已有提交。这些条件不满足时不建 Worktree、不留下本次执行记录；仓库还没有提交时提示先提交一次。模型缺失时只对 Pi 拒绝派发，提示“不在 Pi 会话里时，在 .knit/workflow.yaml 里写 model，或加 --model provider/模型”。Antigravity 派发还检查可用的隔离环境（第 7.4 节）。
- 依赖检查包括已归档的任务，只在派发时做，主会话直接做任务不检查。依赖是 `done` 或更早的状态时拒绝，提示还没有交付，交付并合并之后再派发；被取消的依赖仍拒绝。主检出里找不到依赖时拒绝，提示可能已经在任务分支上交付但还没有合并，也可能确实不存在；按任务 ID 在任务分支的任务文档里找得到时，给出对应的 `knit/<任务目录名>` 分支和在主检出里运行的 `git merge --no-edit '<分支名>'` 命令。主检出里是 `delivered` 时，任务分支不存在，或该分支已是主检出当前 `HEAD` 的祖先，才放行；分支还在但不是祖先时拒绝，提示还没有合并并给出合并命令。任务目录被 Git 忽略、归档留在主检出而代码还在任务分支上的项目也按此判断。主会话直接交付、没有任务分支的依赖可以放行；分支被手工删除但没有合并的情况无法判断，不处理。
- 使用独立 Worktree 时先准备 Worktree，再按第 5.2 节的来源拼交接。建不出来时拒绝派发，原样给出 Git 的错误。点名的资料读不出或角色文件不存在时也拒绝；仓库资料在主检出里有而 Worktree 里没有时，提示该路径，并说明它还没有提交，所以任务的 Worktree 里没有。这些拒绝条件都不运行准备命令。
- 交接拼好之后，仅在独立 Worktree 里按顺序执行 `worktree.setup`。命令经系统的 shell 执行并继承 Knit 的环境。每次准备把前 64 KiB 的标准输出和标准错误实时写到派发进程的标准错误。任一命令失败就停止派发，报告命令、退出码和该命令最后 64 KiB 的输出。配置的单条命令时限届满时终止命令进程组，按下一条规则撤回。全部成功才写入完成标记，再拍 `before.json`、登记执行并启动执行者。准备命令生成的文件不算执行者的改动。
- 派发被拒绝时不留下这次执行记录，撤回这次派发新建的 Worktree 和分支，已有的 Worktree 和分支不动；为已有分支重建的 Worktree 只撤回新目录。交接被拒绝时不强制删除；运行过准备命令之后的撤回强制删除新目录，清掉准备过程中留下的未入库文件和被忽略的目录。撤回失败时一起报告 Git 的错误；撤回成功后，下次派发重新建目录、重新运行准备命令。
- 报告是执行者的最后一条消息，全文存成 `runs/<run-id>/report.md`。环节声明的 `report` 字段放在报告结尾的 JSON 代码块中。在项目当前检出执行时，所有环节都用这个代码块里的 `changedPaths` 列出本轮实际改动的具体文件，路径相对项目根。只读审查写 `[]`。例如审查修复了 `src/a.ts`，报告末尾给出 `{"verdict":"pass","changedPaths":["src/a.ts"]}`。
- 校验报告字段时，只解析最后一个顶层代码块。开围栏须位于行首，可用反引号或波浪号。尾块未闭合、JSON 无效、字段不符或报告正文为空时，在原会话要求补报一次。补报仍读不出就记为失败，保留补报原文。
- 模型请求出错、Pi 自己重试之后仍然失败时，记为失败 `执行者出错：<模型服务给的原因>`，不要求补报，不存报告。后台执行和窗格里执行记的一样。
- 模型、工具或报告失败后由主会话决定是否重新派发。会话选择见第 7.1 节。
- `knit run start` 默认连续推进工种流程。首环节通过校验、完成工作树准备并登记后，命令返回。协调子进程在首个执行目录的 `coordinator.json` 保存进程身份、发起会话默认值、本轮运行 ID 和停机原因，随执行目录一同清理。
- 每批结算后，协调器重读任务、流程和配置。下一步为环节时自动派发，包括尚有返工次数的 `changes_requested`。单执行器失败或返回 `blocked`、下一步是收尾、裁决、次数上限或已有执行在跑时，协调器停止。续派准备失败时，停机记录保留具体原因。
- `run wait` 跨过环节切换间隙，直到停机或超时。协调器异常退出且执行者已停止时，等待返回诊断。`run cancel` 先终止后续推进，再取消并结算执行者。任务确认、关闭和取消归档须等推进结束。
- 执行进程意外退出时不自动恢复：`run status` 会指出，`run cancel` 把这次执行记为失败，之后才能再派发。
- 执行目录的进程登记和工作区快照损坏时按第 7.3 节处理。
- 执行过程可通过会话记录和 `knit run status` 查看。执行者在 Rex 窗格中运行时，也可以直接查看窗格（第 7.2 节）。

### 7.1 返工

单执行器审查按 `onVerdict` 决定去向。具备 `write` 时审查者直接修复范围内的小问题并重新验证；只读审查把每处问题的位置、对应场景和验收办法交给主会话。

| 结论 | 含义 | 默认单执行器流程中的去向 |
| --- | --- | --- |
| `pass` | 所有完成条件通过验证 | 交回主会话核对、收尾 |
| `changes_requested` | 有需交回处理的修改 | 回到实现环节 |
| `blocked` | 缺少验证条件 | 留在审查环节，主会话处理阻塞 |

并行审查按批次汇合（Join）。还有成员在跑时继续等待。全员正常结束且都给出 `pass` 时按 `onVerdict.pass` 跳转，缺省顺序推进。任一成员失败、受阻或要求修改时，整批交回主会话。主会话按通知中的执行器、报告路径和结论或失败原因核对分歧，汇总后用 `--instruction` 派发。默认去 `onVerdict.changes_requested` 指向的环节，未配置时回到当前环节。裁决时也可通过 CLI 的 `--stage` 指定环节，派发仍检查进入次数上限。

环节开启 `resume: true` 后，派发时在同一需求摘要、环节、执行器和 Agent 下查找最近一次已结束且有恢复标识的执行，正常结束或因模型错误、报告读不出来、中途退出等失败都可以续聊。向前查找时遇到按第 3.3 节规则阻断续聊的匹配执行，就使用新会话，即使这条记录缺少恢复标识也停止查找。失败重试仍由主会话显式派发，不改变执行计数、返工上限和状态推进规则。恢复失败执行时，增量交接说明上次失败原因，提醒执行者检查 Worktree 保留的改动、继续剩余工作和验证、按格式提交完整报告；附上主会话修改指令（如有），审查仍附上本轮 Worktree 改动摘要。正常返工和复审沿用原有增量交接。

Pi 用 `--session <路径>`，核对原生文件中的会话头、历史交接和助手回复，并在启动时恢复首轮的系统提示。Pi 将相同的系统提示沿用到下一轮，新增的用户消息仅含增量交接。Antigravity 用 `--conversation <ID>`，通过原生事件或钩子核对对话 ID。开启续聊的环节在执行目录保存 `standards.sha256`，涵盖该执行者收到的规范及避坑分区。规范摘要缺失或变化、没有匹配的恢复标识、原生记录失效或恢复启动失败时，Knit 使用本轮完整交接（含主会话修改指令）新开客户端。成功恢复并开始本轮工作后，模型、工具或报告错误按正常失败路径结算。`run status` 和 `worker.log` 显示续聊结果或回退原因。Pi 续聊期间，`run status` 给出正在追加的原生 JSONL 文件路径。重新确认变更的需求或指定 `knit run start <任务> --fresh` 时使用完整交接。

返工上限 5 轮，在 `workflow.yaml` 顶层的 `maxRepairRounds` 改。

审查者改过的文件记在 `record.json` 里这次审查的名下，交付预览里单独标出。这些修改没有第二个人再看；Trellis 的审查者也是直接修。

让返工少发生、发生了能收敛，靠下面三样，程序只做第一样：

- 使用全新会话再次进入一个环节时，执行者收到上一批各成员的报告，以及自己上一次进入该环节的报告。并行复审时，每位审查者收到实现者的新报告和自己上一轮的审查报告。
- 审查的角色文件要求：没修掉的问题逐个写清位置、哪里不对、对应哪条完成条件、怎样算修好；已经修掉的另写改了什么；再次审查时先逐条判定上一轮的问题有没有修好，再看有没有新问题。
- 实现的角色文件要求：返工报告逐条回应审查报告里的问题；上一轮没修好的问题，先写出上次的改法为什么不行，再动手。

程序不校验报告里问题的写法，不给问题编号，也不跨轮比对是不是同一个问题。

到上限时停下，交回主会话，不生成汇总。通知里列出各轮报告的路径和四条可以走的路，四条路是固定的文字：

1. 主会话直接修。
2. 拆成更小的任务。
3. 需求本身有问题就改需求。
4. 用户决定带理由接受，理由写进「结果」。

任务完成时如果返工过，主会话问用户要不要把原因记进避坑清单或规范。这一条写在交付规范里，随规范给主会话（第 5.1 节）；程序不检查。

### 7.2 Rex 窗格

Knit 使用 Rex `0.1.0-preview.25`（API revision 24）起的窗格协议。`knit run worker` 启动时读取主检出的 `.knit/config.json`，配置无效时报告错误并退出。`run.mode` 为 `"auto"`（缺省）且主会话的 `REX_BLOCK` 非空时，worker 尝试通过浮动窗格启动支持窗格的原生客户端。`REX_BLOCK` 缺失或为空，或 `run.mode` 为 `"background"` 时，worker 跳过 `rex`，直接在后台启动客户端。用户可以在窗格里查看过程、继续输入和处理审批。窗格和后台复用会话执行与报告规则。

后台进程用 `rex --autostart=false api call -s "$REX_BLOCK" <方法> <JSON>` 管理窗格。Rex CLI 根据主块定位所属会话，自动在方法参数中补全 `session_id`。后台进程用 `rex --autostart=false wait <窗格块 ID> -s "$REX_BLOCK"` 等待新窗格里的程序结束。

- 派发、等待、通知、状态、取消的命令和输出都不变。后台进程照旧启动，它开窗格、等窗格里的程序结束、记结果。
- 窗格开在主会话所在的窗口里，标签是 `knit <执行 id>`，开完就最小化，不抢焦点。执行者交报后退出客户端，窗格随之关闭。
- 窗格里的 Pi 扩展从 `agent_settled` 采集最后一条助手消息。`agy` 通过 `Stop` 和当轮转录区分等待、提交和权限阻塞，补报使用 `Stop` 的 `continue` 回执。等待输入或审批期间，执行保持进行中。窗格收到原生钩子的 `transcriptPath` 后，将路径原子写入执行目录的 `session-file.txt`，关窗或取消时据此记录原生转录。后台 `agy` 保存 stream 事件日志。
- `agy` 当轮执行出错时记录失败原因。正常返回时，首行 `KNIT_AGY_SUBMIT` 提交的报告按环节声明校验字段，即使同轮早前有工具被拒。首行 `KNIT_AGY_PERMISSION_BLOCKED` 表示权限阻塞。回复缺少提交和等待标记时，权限错误和本轮新增的 `denied_actions` 任一项都足以判定权限阻塞。结算时保留阻塞原因和被拒操作。后台收到 `KNIT_AGY_WAITING`，或漏标且没有权限拒绝证据时，在原 stream 会话中至多追问一次，要求以 `KNIT_AGY_SUBMIT` 提交完整报告。追问后仍未提交则记为失败。
- `rex` 命令运行不了或窗格开不了时，后台沿用本次选定的会话方式。窗格打开后 20 秒内执行者未登记 `pane.json`，Knit 先关窗。原生恢复在这里启动失败时，Knit 按第 7.1 节使用完整交接重开；新会话在窗格未能启动时改在后台执行。原因写入 `worker.log`。已开始执行本轮指令的窗格按本轮结果结算。
- 模型在 Pi 里找不到时不发消息，记为“执行者启动失败”，和后台执行一样。
- 用户在窗格里按 Esc 中止执行者：这次执行不结束，窗格留着，界面上提示可以接着输入；输入之后执行者接着做，最后照常交报告。代价是中止之后走开，这次执行会一直算正在跑，直到接着输入、关掉窗格或者运行 `knit run cancel`。
- 窗格在执行者交报告之前被关掉：先停止已登记的窗格进程及其子进程，再记为失败“执行者的窗格关掉了，没有交报告”。
- `run status` 显示执行者所在的窗格。后台进程意外退出而窗格还开着时，也会提示执行者可能仍在修改 Worktree。`run cancel` 通过 `pane.json` 找到 Rex 启动的执行者，并停止受管理的进程。
- 窗格客户端先登记自身进程，再确认后台进程仍在运行，然后发送第一条消息。取消会在后台进程退出之后再检查一次窗格登记。
- Rex 的接口和本机核实过的表现记在 `docs/research/REX-PANE.md`。

### 7.3 执行目录里的文件坏了

执行目录 `.knit/.runtime/runs/<执行 id>/` 中的进程登记和快照用于以下操作。

| 文件 | 什么时候写 | 坏了之后 |
| --- | --- | --- |
| `worker.json`、`pane.json` | 后台或窗格启动时，记录进程号和启动标识 | 损坏或消失时，状态、等待和取消均视为缺少该进程的登记 |
| `before.json` | 派发时，记录工作区 | 结算将执行记为失败，原因包含文件名，改动文件数为 0。`knit run cancel` 也能完成结算 |
| `after.json` | 审查以 `pass` 结束时，记当时的工作区 | `knit deliver --preview` 报错退出；`knit deliver` 不读它，照常交付 |

恢复 `worker.json`：

1. 停掉这次执行的进程：`pkill -f <执行 id>`。后台进程和它启动的 Pi，命令行里都带着执行 id。执行者在 Rex 的窗格里跑时，另外关掉那个窗格。
2. 删掉 `worker.json`。
3. 运行 `knit run cancel <任务>`。这次执行记为失败「执行进程意外退出」，按执行位置和已有报告登记改动文件，之后可以重新派发。

只删文件、不停进程的话，`knit run cancel` 照样把这次执行记为失败，但进程还在跑，还会接着改工作区。

`before.json` 损坏或丢失时，结算缺少派发时的记录可比，这次执行改了哪些文件记不下来（改动文件是 0 个），这些文件不会进交付的提交。要留下的改动，在 `knit task close` 时用 `--paths` 登记。

恢复 `after.json`：删掉它。预览不再标出审查通过之后又改过的文件，别的不受影响。

### 7.4 Antigravity 工具隔离

Antigravity 执行者要求 macOS 和 `agy ≥ 1.5.13`。预检在 `sandbox-exec` 中运行 `agy --version`，按主版本、次版本和补丁版本的数值依次比较，预发布后缀不参与比较。派发在创建 Worktree 和执行记录之前核对客户端、系统沙箱及欠缺的能力。`exec` 同时需要 `read` 和可用的 macOS 命令进程跟踪器。跟踪器由带 macOS 开发工具的构建生成并随包安装，派发前会在系统沙箱里验证它。Worktree 中已有 `.agents/hooks.json`，或配置链接会屏蔽 Knit 隔离钩子时，派发给出具体原因。准备命令完成后再次核对隔离条件，发现冲突就撤回本次新建的 Worktree，执行记录还未登记。

- `tools` 省略或写 `all` 时请求所有能力。显式数组为能力上限，`[]` 关闭项目工具。`PreToolUse` 对原生工具核对能力及文件的实际路径。`PreToolUse` 放行只更新界面进度清单的 `update_steps`。读取工具需要显式提供非空路径。`find_by_name` 和 `grep_search` 可传 `.` 搜索执行者所在的检出根目录；在项目当前检出里执行时，沙箱也会阻止递归搜索读取本次运行目录。第 5.2 节的主检出任务目录与历史运行目录通过 `read_file` 目录规则只读放行，当前执行目录除外。`allowNonWorkspaceAccess` 保持 `false`，`trustedWorkspaces` 只列执行者所在的检出目录，启动时无需 `--add-dir`。`edit_file` 与其它原生写入工具共用该检出的写入边界。
- `PreToolUse` 先核对会话。恢复的对话 ID 不匹配时，Broker 直接返回会话的拒绝原因；通过后才核对工具。`agy` 自 1.5.25 起会在用户或工作区钩子执行出错时放行。执行者的 `PreToolUse` 客户端在输入处理失败、Broker 连接异常或回执无效时，以退出码 `0` 输出显式 `deny`，并在 `reason` 中以 `Knit：` 标明原因。客户端的默认期限为 8 秒，早于宿主的 10 秒钩子超时。
- 会话继承用户的许可与拒绝规则。后台和 Rex 窗格均清空询问规则，对允许的 Worktree 读写与命令统一返回 `auto_approve`（避免最小化的 Rex 窗格卡在审批卡），同时用 `permissionOverrides` 将原命令交给 `agy` 核对用户拒绝规则。命中拒绝规则或超出能力上限的调用仍直接拒绝；通过校验的命令直接在命令沙箱内执行。
- 环节没有 `external` 时，主目录的外部定制不影响派发。启动 `agy` 的系统沙箱屏蔽工作区和主目录的 MCP、插件、外部钩子以及 `skills`、`rules`、`workflows`、`agents` 文本定制，覆盖兼容目录、发现清单和对应的符号链接目标。
- `external` 需要同时声明 `network`。`agy` 可以读取上述定制文本和清单，包括 `~/.agents/skills/`、`~/.gemini/antigravity-cli/skills/` 和 `~/.gemini/skills/`。外层沙箱保护这些只读输入及其符号链接目标，`PreToolUse` 继续核对工具调用。
- 声明 `external` 时，预检检查工作区和主目录的 `mcp_config.json`、工作区 `.mcp.json`、插件目录及 `plugins.json`。空的 `mcpServers`、空插件目录或空插件清单可以通过。工作区 `.agents/plugins/` 下仅有主会话插件目录 `knit/` 时也可以派发。同级有其它条目时报告冲突条目的路径。兼容目录和主目录中的同名插件仍按外部插件检查。已有 MCP 服务、其它非空插件来源、外部 `hooks.json` 或工作区 `.gemini/config.json` 会使派发报告冲突路径。新 Worktree 的预检读取将要检出的 Git 版本。在大小写不敏感的检出中，预检合并检查仅大小写不同的目录里的条目。已有 Worktree 的预检读取磁盘配置。外层沙箱始终屏蔽这些自动启动来源和 `~/.gemini/config/config.json`，并允许 `agy` 读取 Knit 安装的 `.agents/hooks.json`。模型连接由 `agy` 管理。
- 所有工具配置下，外层沙箱和 `run_command` 的命令沙箱都拒绝读写 `.agents/plugins/knit/` 及其符号链接解析后的目录，主会话插件的钩子和讨论规范只供主会话使用。插件路径指向 `.agents` 或其隔离钩子 `hooks.json` 时，预检拒绝派发。
- 外层系统沙箱允许 `agy` 在 Worktree 内写项目文件，另外给 CLI 自己的转录、数据库和临时文件留出所需写入路径。工具核对拒绝向这些 CLI 状态路径写入。Worktree 的 Git 元数据、Knit 控制文件、Pi 桥接和客户端配置由系统沙箱保护。Knit 在 Worktree 内创建普通钩子文件。`agy` 1.5.13 会忽略指向 Worktree 外的配置链接。结算时，Knit 依据本次执行保存的配置副本移除由它生成且内容未变的钩子文件。
- `run_command` 通过执行进程登记原命令与工作目录。为使 Knit 能在收尾时回收命令，门禁拒绝带有真值 `IsDaemon`、`RunPersistent` 或 `RequestedTerminalID` 的请求。通过钩子与拒绝规则核对后以单次请求交给独立命令进程，返回原命令的标准输出、标准错误和退出码。`agy` 1.5.13 的转发命令使用临时目录中的固定入口，通过仅对该次调用生效的环境变量传入请求标识。入口本身没有命令参数。会话为该入口添加放行规则，系统沙箱保护入口文件。具备 `exec` 时可查询命令状态，以及通过 `manage_task` 列出、查询或终止后台任务。终止任务会关闭转发客户端，执行进程在连接断开时停止对应的命令。命令继承宿主环境，移除 Pi 主会话私有变量，将 `PWD` 设为请求的工作目录，`TMPDIR` 指向本次执行临时目录中的 `tmp/`。即使环节只有 `read` 和 `exec`，命令也能在该目录创建临时文件。命令由 macOS 自带的 `/bin/ksh -c` 在请求的工作目录中执行。只读环节也能直接使用 here-doc，相对路径按该工作目录解析。使用 Bash 专有语法的脚本可显式指定 Bash，macOS 自带的 Bash 3.2 在只读目录中使用 here-doc 时仍受其临时文件机制限制。只有具备 `write` 时才能写 Worktree 中的项目文件。缺少 `network` 时关闭命令联网，并通过钩子拒绝原生联网工具。命令沙箱规则携带本次命令和执行的标识，子进程在父进程退出或另建进程组后仍带有标识。Knit 在命令返回时回收该命令的进程，并在取消或收尾时按执行标识回收剩余进程。跟踪器报错时仍清理临时目录和定位文件，在执行记录中保存结束时间和失败原因。

## 8. 完成与交付

确认、完成、取消和实际交付从主检出取得与派发、结算相同的任务锁，再读取当前任务并执行写入。非 Git 项目也使用 `.knit/.runtime/<任务 ID>.lock`。锁忙时提示稍后重试，交付预览保持只读。

任务完成之后，交付不再评判它做得规不规范。质量的门在「完成」，交付负责归档和提交；自动合并开着时，成功之后再合并和清理 Worktree。

### 8.1 完成

- `self`／`none` 任务：主会话 `task close` 并写「结果」。
- `independent` 任务有有效的 Knit 审查通过记录时，可直接用 `task close --result` 收尾。当前需求的最新批次须全员正常结束并给出 `pass`，之后又执行实现环节或审查失败时，须重新取得通过记录。缺少有效记录时，如已通过其他方式完成审查，或用户明确要求直接完成，须在收尾时加 `--reason <说明>`，说明去除首尾空白后须有内容。Knit 将 `未通过 Knit 独立审查记录，按说明完成：<说明>` 追加到 `task.md` 的「结果」。

### 8.2 交付

交付做两件事：把任务目录归档、状态改成 `delivered`；项目在 Git 仓库里时，再把这个任务的改动提交成一次提交。Git 不是必须的：项目不在 Git 仓库里时只归档，不提交。Knit 任何时候都不推送。

只有这几种情况不交付：

| 情况 | 处理 |
| --- | --- |
| 任务还不是 `done` | 提示先完成任务 |
| 没有用户授权 | 提示需要授权。归档和提交各自都要授权，所以不在 Git 仓库里时也要 |
| 在 Git 仓库里，没有给提交文案或文案是空的 | 提示给出文案 |
| 项目配置有误 | 指出 `.knit/config.json` 的字段问题，归档之前就拒绝 |
| 查询待提交文件失败、移动任务目录失败，或 Git 拒绝提交（例如 hook 失败） | 撤回本次写入，报告原始错误和撤回结果 |

实际交付前，主会话须取得用户明确授权。用户可以在任务开始时授权，也可以在交付时通过聊天或选项卡片确认。`--authorization <说明>` 填写这次同意交付的依据或原话，例如“用户在确认卡片中选择了交付本任务”。四个宿主都直接传递授权说明。CLI 去掉首尾空白后检查非空，交付时将说明写入 `record.json` 的 `authorization` 字段。一次授权覆盖任务分支的合并和清理，推送、发布和部署须另行授权。

其它情况只在预览里提示，不拦：

- 记录里的路径现在没有改动（可能已经提交过，或者改回去了）。
- 工作区里有不属于本任务的改动时，按路径排序列出前 10 条，超过时注明总数。当前任务目录和 `.knit/.runtime/` 内的文件排除在外。
- 开启 `worktree.autoMerge` 且任务有 Git Worktree 时，预览只读检查两类风险，每类最多列出前 10 条路径。主检出的未提交改动可能挡住自动合并，检查时排除当前任务原目录与 `.knit/.runtime/`。从主分支和任务分支的共同祖先起，主分支改过的路径如果与任务分支已有提交、预览待提交文件或随交付提交的原任务目录和归档目录重叠，自动合并可能冲突。
- 子任务还没结束。
- 有文件在审查通过之后又改过（标出来，不拦）。

哪些完成条件没有验证，程序判断不了：它们写在「结果」里，预览把「结果」全文列出来。

提交文案只要求非空，不做格式检查；格式写在交付规范里。

使用独立 Worktree 的任务，位置和分支使用第 2 节的算法：交付前先核对它正检出在 `knit/<任务目录名>` 分支上，分支切偏或处于 detached HEAD 时拒绝预览与交付并给出恢复命令；提交在这个 Worktree 的 `knit/<任务目录名>` 分支上；自动合并关着时，主检出的当前分支和 `HEAD` 不变。原任务目录与归档目标都未被 Git 忽略时，归档移进这个 Worktree；任一位置被忽略时，归档留在主检出，避免删除 Worktree 时丢掉任务记录。是否忽略按交付所在检出的 Git 规则判断，与预览的文件筛选一致。直接在项目当前检出执行或由主会话完成的任务，在主检出的当前分支上归档和提交，不核对分支；不在 Git 仓库里的项目仍只在主检出归档。独立 Worktree 模式下，项目配置的 `worktree.autoMerge` 开着时，Knit 在交付成功后合并和清理；关着（缺省 `false`）时，主会话根据交付输出在主检出手工合并和清理（第 8.3 节）。

任务展示和交付将各次执行记录的路径与主会话用 `task close --paths` 登记的路径去重。交付另计任务目录（原来的位置和归档之后的位置），取其中当前确有改动的文件。共享检出以整份文件交付，包含该文件中用户和其他任务的未提交修改。需要分别交付同一文件的不同修改时，从首次派发就让各任务使用独立 Worktree。被 Git 忽略的不在内。预览为结论是 `pass` 或 `changes_requested` 的执行所改文件标出「审查改过」。复现环节的 `reproduced` 等结论只登记文件归属。文件筛选、记录里现在没有改动的路径、不属于本任务的改动和审查之后的变化都在任务的交付检出中核对。

预览对待提交路径按第 5.2 节的规则扫描 `git diff HEAD` 的新增行以及未跟踪文件内容。「疑似削弱门禁的改动」列出最多 10 处及超出时的总数，供用户授权前核对。命中只用于提示，派发、审查结论和交付条件均沿用原规则。

审查通过之后又改过的文件也标出来：一次执行以 `pass` 结束时，把那时的工作区记录存成执行目录里的 `after.json`（格式和派发时的 `before.json` 一样）；预览按当前需求最新通过且仍有效的审查批次，取其中最后结束的执行作比较。要提交的文件里现在的样子和记录不一样的标 `审查通过之后又改过`。执行目录是本机的运行时资料，那份记录不在了（清掉了、换了机器）就不标。

步骤：

1. 预览（`--preview`，什么都不改）：列出任务目录要移到哪里、要提交的文件、上面的提示、「结果」和提交文案。当前检出模式列出交付分支。独立 Worktree 模式另列出 Worktree 的位置和分支、实际归档检出里的绝对位置（被忽略时是主检出），写明提交在任务分支上；自动合并关着时写明不会合并，开着时写明交付之后会合并进主检出的哪个分支，再删除哪个 Worktree 和任务分支。
2. 状态改成 `delivered`，记下授权，把主检出的任务目录移到归档所在检出的 `.knit/tasks/archive/<YYYY-MM>/`。使用独立 Worktree 且任务目录没有被忽略的任务，若任务分支带着建分支时已入库的旧任务目录，先将旧目录备份在 Worktree 的父目录下；这次提交删除它在原位置的那一份，归档里放主检出当前的内容，成功后删除临时副本。跨文件系统的移动先复制完整内容再删除源；复制失败保留源并清理半份副本，删除源失败时用完整副本补回源。
3. 在 Git 仓库里并且有要提交的文件时：在交付所在检出只暂存这些文件，提交一次。其它改动不动，原来已经暂存的别的文件也不进这次提交。不跳过 hook，不推送。提交说明的末尾由 Knit 加一行 `Knit-Task: <id>`。没有要提交的文件时（例如 `.knit/` 被 Git 忽略，任务又没有别的改动）不提交。第 2 步的任意目录移动失败，或 Git 拒绝提交时，都撤回：撤掉这次暂存，把任务目录移回主检出原位置，恢复原来的 `task.md` 和 `record.json`（状态 `done`、撤回授权）；任务分支原有的旧任务目录也原样恢复，清掉临时副本和本次新建的空归档目录。撤回遇到文件版本冲突或移动失败时，逐项报告未完成的步骤，保留需要人工恢复的备份。
4. 主检出尚无 `HEAD` 时可以生成首次提交。子模块只提交新增、删除或提交指针的变化。`git status` 失败时撤回交付。核对提交里的文件与提交之前算出来的一致；读取提交摘要或文件清单失败时报告 Git 错误，提交保留。文件清单不一致（hook 改过提交的内容）就报告差异，提交保留。
5. 成功输出归档位置、提交号和首行。当前检出模式还输出交付分支名，独立 Worktree 模式还输出分支名和 Worktree 的位置。自动合并关着且生成提交时，输出「这个提交还没有合并进主检出的分支」，下一行给出在主检出运行的 `git merge --no-edit <分支> && git worktree remove <位置> && git branch -d <分支>`，其中分支名和 Worktree 路径都采用 shell 引用。交付此时保留任务分支和 Worktree。
6. 自动合并开着且任务 Worktree 存在时，交付成功后在主检出里合并任务分支，再清理 Worktree 和分支（第 8.3 节）。没有要提交的文件时也做这一步；交付撤回时不做。输出写明合并进了哪个分支、删除了什么；成功合并后的归档位置指向主检出，合并失败时仍指向实际归档所在的检出。合并失败或清理被 Git 拒绝时，任务仍然是 `delivered`，退出码仍为 0，Git 原始输出和后续处理说明都写在标准输出里，让桥接同时看得到交付成功和后续失败。
7. 实际交付成功后，按 `runtime.retainDays` 清理 Git 主检出或非 Git 项目 `.knit/.runtime/` 中的过期资料。预览、拒绝和撤回均跳过清理。无法确认 Git 主检出、扫描或删除出错时在标准输出写明原因，交付保持 `delivered`，退出码仍为 0。
   - `runs/` 路径须无符号链接。只考虑其普通直接子目录，跳过本次交付的运行 ID。有超期候选时，先读取 `.knit/tasks/` 顶层全部活跃任务的 `record.json`，保护其中引用的每个运行 ID，不扫描 `.knit/tasks/archive/`。任何活跃记录读取或解析出错时，报告该记录的错误并跳过本次 `runs/` 删除。
   - 对其余候选，仅当目录及其所有后代条目的修改时间均早于保留期限，且 `worker.json` 与 `pane.json` 均无存活进程时才删除。检查修改时间时不跟随符号链接。已归档任务和无主的超期目录均按此规则回收，清理数量只统计实际删除的运行目录。
   - `host-sessions/` 下的 `*.json`、配套的 `*.json.lock` 和孤立的 `*.lock` 按各文件的修改时间判断是否超期。清理时尝试取得会话锁，锁忙或会话状态尚未超期时整组保留。
   - 顶层 `k-*.lock` 同样按修改时间判断是否超期。本次交付任务、活跃任务和正在持锁的任务都保留锁文件。会话和任务锁的清理只处理普通文件，跳过符号链接。使用者取得锁后核对路径的设备号和 inode，清理期间已被替换的连接会重新取锁。
8. 成功归档的任务有 `parent` 时，检查主检出的活跃任务目录。若能读取父任务且其名下已无其他活跃子任务，在输出末尾列出父任务的标题、ID 和当前状态，提醒主会话核对清单中是否还有待登记的后续子任务。已 `done` 但尚未归档的子任务仍计入活跃目录。此检查只读，无法核实或交付未成功时跳过提示。

不持久化交付的中间状态，也不提供进程被杀掉后的自动续跑或撤回。能捕获的移动错误和 Git 拒绝会按上面的步骤撤回；进程在归档完成、提交之前被杀掉时，需要在提交所在的检出手工提交，归档留在主检出且被忽略时只提交代码。进程在移动途中被杀掉时，先核对主检出的任务目录、目标归档和临时副本，再手工完成交付或恢复原目录、状态和授权，不能假定归档已经完成。主任务没有代码，交付只归档它的目录；在 Git 仓库里且目录没有被忽略时，提交的就是这次移动。

交付之后、合并之前，在主检出运行 `knit context <id>`、`knit task show <id>` 或 `knit run status <id>` 都能查看已交付任务。按 ID 先查主检出的进行中任务，再查主检出归档，最后读取该项目对应任务 Worktree 自己的 `delivered` 归档。`context` 和 `task show` 显示归档目录；归档在 Worktree 中时显示绝对路径。两条命令按提交说明末尾的 `Knit-Task: <id>` 字段查找交付提交，先查主检出 `HEAD`，再查任务分支。每处在最近 20 个含该标记行的候选提交中核对文末字段，找到时显示提交号与首行。任务目录被忽略时，归档留在主检出。合并后优先读取主检出的归档。

新任务可用这份 Worktree 归档的 ID 指定 `--parent` 或 `--depends-on`。派发有依赖的新任务前，依赖的任务分支仍须合并进主检出当前分支。`knit task new` 分配目录名时一并检查主检出任务目录、当前项目的 Worktree 目录和本地 `knit/` 分支。候选名已被目录、分支或已有分支的路径前缀占用时，依次尝试 `-2`、`-3` 等后缀。创建目录时原子占用候选名，遇到并发占用则继续尝试。目录和分支名都遵循所在文件系统的大小写规则。Git 仓库的分支读取失败时，`task new` 返回 Git 错误并停止创建。

### 8.3 合并和清理

独立 Worktree 的任务交付之后，`worktree.autoMerge` 开着时由 `knit deliver` 接着做合并和清理，主会话不重复运行；关着（缺省 `false`）时由主会话接着做。一次交付的授权同时覆盖这些操作，不用再问用户；不包含推送、发布和部署。

在主检出运行 `git merge --no-edit knit/<任务目录名>`，合并进主检出当前所在的分支。普通合并能快进就快进，不能时生成合并提交，不打开编辑器；不要求快进，多个任务依次合并时主分支可能已经向前走了。不用 `--squash` 或 `--no-commit`，结果要落成提交，不留下没提交的合并结果。

合并成功后运行 `git worktree remove <位置>`，成功后再运行 `git branch -d knit/<任务目录名>`。位置和分支以交付输出为准。清理被 Git 拒绝时，未删除的 Worktree 或分支保留，输出 Git 的原话和位置；不用 `--force` 删除 Worktree，不用 `git branch -D`。任务目录被忽略时，归档留在主检出，清理不影响它。没有要提交的文件时也照样合并和清理。

合并失败时，进入了合并状态才运行 `git merge --abort`；主检出里没提交的改动挡住合并、没有进入合并状态时不放弃合并。任务归档已经移进 Worktree 时，放弃合并恢复出来的主检出旧任务目录会被删除，避免再次列出旧任务；当前记录仍在任务 Worktree 的归档里。Worktree 和分支都留着，任务仍然是 `delivered`，提交保留在任务分支上。输出写明交付已经成功、提交在哪个分支、合并没有成功和 Git 的原话。主会话把这些给用户看并问他怎么处理，不自己解决冲突，不强行合并。

自动合并失败或清理被拒绝时，`knit deliver` 的退出码仍为 0：已经交付，没做成的是之后的步骤。主会话必须看标准输出里的合并和清理结果，不能只看退出码。交付被撤回时不合并、不清理；没有任务 Worktree 或不在 Git 仓库里的项目不走这些步骤。

取消任务（`knit task cancel <任务> --reason <原因>`）先把状态改成 `cancelled`，理由写进「结果」，把任务目录归档到主检出；写入发生版本冲突时拒绝，不归档、不清理。归档移动失败时，按刚写入的文档版本恢复取消前的状态、环节和结果，返回归档错误。若恢复时遇到版本冲突，一并报告冲突。有执行还没结束、任务已经交付或已经取消时不能取消，理由不能为空。取消由用户决定，主会话不自己取消；取消的任务不再继续，要做就新开任务。

`knit task cancel <任务> --preview` 可省略 `--reason`。预览只读，不取写锁。任务缺失、已交付、已取消、有未结束的执行或仍有活跃协调器时，预览和实际取消给出相同的拒绝原因。成功时列出标题、ID、按取消时所在月份计算的归档路径、计划强制删除的 Worktree 和分支。当前检出模式会说明保留检出及未提交改动。独立 Worktree 按 Git 状态统计待丢弃的文件总数及前 10 个路径，分别计数暂存、未暂存、删除和未跟踪文件。同一路径可以计入多个分类，总数按路径去重。`--preview --json` 提供 `archiveDir`、`projectCheckout`、`worktree`、`removeWorktree`、`deleteBranch` 和 `discarded`。实际取消会重新检查当时的状态。

当前检出模式取消后保留执行目录、用户分支及未提交的改动。独立 Worktree 的任务取消并归档成功后，按第 2 节的 `taskWorktree` 算法计算位置和 `knit/<任务目录名>` 分支，只清理这个任务的 Worktree 和分支。目录仍有 `.git` 时运行 `git worktree remove --force <位置>`；目录丢失或缺少 `.git` 但任务分支还在时先运行 `git worktree prune`，再用 `git branch -D knit/<任务目录名>` 删除任务分支。取消清理是强制的，里面未提交的改动找不回来，不改变交付之后不强制清理的规则。

输出列出删除的 Worktree 和分支；目录已不在时说明位置和 prune，成功删除有未提交改动的 Worktree 时说明改动已经丢弃，并列出文件数（暂存、未暂存、删除和未跟踪的文件，重命名按旧、新两个路径计数，不计被忽略的文件）。Git 拒绝清理时，任务仍是 `cancelled` 并且已在主检出归档，退出码仍为 0；标准输出原样给出 Git 的错误和留下的 Worktree 或分支位置。没有 Worktree 也没有任务分支时跳过清理输出。取消归档成功后，按第 8.2 节步骤 8 在输出末尾提示已无活跃子任务的父任务。提示不改变取消结果或父任务状态。

## 9. 命令与工具

命令行：

```
knit init [--pi] [--agy] [--workbuddy] [--qoder] [--force] [--dir <目录>]
knit upgrade [--pi] [--agy] [--workbuddy] [--qoder] [--dir <目录>]
knit task new --title <标题> [--workflow <工种>] [--verification <方式>] [--priority <级别>] [--parent <父ID>] [--depends-on <ID...>]
knit task ready <id>
knit task close <id> --result <总结> [--paths <path...>] [--reason <说明>]   完成 ready 或 active 任务
knit task close <id> --paths <path...>        给 done 任务补录改动文件，保留状态和结果
knit task list [--archive] [--grep <关键词>] [--limit <数量>] [--json]
knit task show <id> [--json]               查看任务详情和执行历史
knit task cancel <任务> --preview [--reason <原因>] [--json]
knit task cancel <任务> --reason <原因>       取消并归档；使用独立 Worktree 的任务强制清理其 Worktree 和分支
knit run start <任务> [--step] [--model <模型>] [--thinking <等级>] [--instruction <修改清单> | --instruction-file <文件>] [--stage <裁决目标环节>] [--fresh]
knit run status <任务> [--json]
knit run wait | cancel 都按任务 id
knit context [任务] [--json]              讨论规范、任务信息和补充规范，可按块输出 JSON
knit context --use <任务> | --unuse       选中或清除当前宿主会话的任务
knit hook agy <事件>                     Antigravity 插件钩子的入口
knit hook workbuddy <事件>               WorkBuddy 项目钩子的隐藏入口
knit hook qoder <事件>                   Qoder 项目钩子的隐藏入口
knit deliver <任务> --authorization <说明> [--message <文案> | --message-file <文件>]
knit deliver <任务> --preview [--message <文案> | --message-file <文件>]
knit standards list [--json]
knit standards pitfalls <环节>
knit standards record --section <分区> --title <标题> --body <正文>
knit workflow show
knit workflow validate [--env]
```

CLI 和宿主钩子从当前目录往上查找最近的项目 `.knit/`，到 Git 工作树边界为止。尚未初始化时，`init` 在 Git 工作树根目录生成文件，非 Git 项目在指定目录生成文件。

`knit workflow validate` 校验流程文件，错误按行号列出。加 `--env` 时，流程有效后再逐项检查 Node ≥ 24、`.knit/config.json`、Git 工作区与初始提交，以及各环节和并行执行器用到的客户端。预检也会逐一核对流程引用的角色文件，路径相对项目根目录解析。缺失或非普通文件的路径会一并列出，提示补齐角色文件，默认角色文件可用 `knit init` 补齐。省略 `agent` 时按当前派发入口选择，普通终端默认用 Pi。预检按实际 Agent 核对生效的模型格式和思考等级，并指出不兼容的环节或执行器。Pi 检查可执行文件和模型来源，模型可取执行器、流程顶层或 Pi 主会话的设置。Antigravity 按工种生效的 Worktree 模式和不同 `tools` 组合检查 `agy` 版本和 macOS 隔离条件，以当前 `HEAD` 预检新任务。整个检查只读，无需创建工作树或调用模型。全部通过时输出环境就绪并返回 0，有阻碍派发的问题时列出原因及修复建议并返回 1。

`knit init` 默认只生成 `.knit/`。首次初始化或以后补装时，`--pi`、`--agy`、`--workbuddy`、`--qoder` 可以任意组合。初始化结束时，若没有配齐任何主会话桥接，输出会列出各客户端的安装命令，提示 Pi 和 Antigravity 检查派发环境，Qoder 和 WorkBuddy 使用原生工具与子 Agent。本次创建了初始化任务时，引导和第 10 节的桌面钩子告警都在 `初始化任务:` 行之前。

`task list`、`task show`、`run status` 和 `standards list` 默认输出文本。传 `--json` 时，成功只向标准输出写一个 JSON 对象，失败只向标准错误输出原因并以非零码退出。

| 查询 | JSON 内容 |
| --- | --- |
| `task list` | `archive`、筛选后的总数 `total`、上限 `limit`（省略时为 `null`）、按展示顺序截取的 `tasks`、损坏目录 `broken` 和 `unmergedBranches`。任务条目含 `dir`、`parent`、`dependsOn`、`blockedBy`、草稿齐备信息 `readiness` 及未结束的执行 `running`。 |
| `task show` | 任务元数据、有效状态及下一步提示、目录、Worktree、提交摘要、待澄清项 `clarifications`、改动 `changedPaths` 及执行历史 `runs`。 |
| `run status` | 当前或最后一批执行 `members`、协调器 `coordinator`、按批次排列的 `stageChain`、流程判断 `next`、操作提示 `nextActions`、任务目录和 Worktree。 |
| `standards list` | `standards` 中每项给出路径、标题、内置标记、适用环节 `stages`、未知环节 `unknownStages`、正文字节数 `bytes`、解析问题 `problems` 和展示说明 `status`。 |

`knit task list` 保留优先级、ID、状态和标题，将活跃子任务缩进在父任务下，每层两个空格。顶层和同级子任务各按优先级、创建时间排序。父任务已归档、缺失或未命中筛选时，子任务在顶层显示 `父:<ID>`。`阻塞:<ID 列表>` 列出尚未归档交付、已取消或任务分支尚未合并进当前 `HEAD` 的依赖。

`--archive` 平铺归档任务，按 `createdAt` 从新到旧排列，同一时间按 ID 升序排列。归档列表从 `task.md` 开头字段读取状态和标题等信息，跳过开头字段损坏的目录。按 ID 执行 `knit task show <id>` 可查看任务文档与执行记录的具体错误。

两个列表都支持 `--grep`，忽略大小写匹配 ID 或标题中的关键词。无匹配时显示 `没有匹配的任务`，省略筛选且列表为空时显示 `没有任务`。`--limit` 接受无前导零的十进制正整数，最大为 `9007199254740991`，参数无效时命令报错退出。匹配数超过上限时，按展示顺序取前 N 条并提示 `仅显示前 N 条，共 M 条`。活跃列表末尾按目录顺序显示前 5 个损坏目录及各自的首个错误，超出时再显示 `另有 N 个损坏目录未列出`。损坏目录与未合并分支的提示独立于匹配条数。

`knit task show <id>` 在任务 Worktree 含有 `.git` 时显示路径和任务分支。待澄清计数下逐行列出解析到的 blocking 摘要（最多三项，每项最多 120 字符）。有执行记录时，每次执行占一行，列出 ID、环节、并行成员的执行器、Agent 和结果（进行中、失败原因、结论或正常结束）。

执行期间，任务行显示 `正在启动`、`运行中 3m`（不足一分钟为 `运行中 <1m`）或 `进程已退出`。并行批次需要主会话裁决时显示 `待裁决`。流程文件缺失或无效时仍可查看层级、依赖和进程状态。在 Git 仓库中，列表末尾列出不属于活跃任务且尚未合并进 `HEAD` 的本地 `knit/*` 分支及 `git merge --no-edit <分支>` 命令。

`run start --step` 仅运行下一个环节。模型、思考等级、修改指令（包括指令文件）、`--fresh` 和裁决目标 `--stage` 仅作用于首环节。续派沿用工作流配置和正常续聊策略。

`knit run status`、`knit run wait` 和 `knit context <任务>` 共用任务状态。并行成员结束且 `report.md` 存在时显示报告路径。执行已记为失败，或启动阶段已过、进程退出而执行尚未结算时，若执行目录中有 `worker.log`，状态中会显示日志的项目相对路径。状态块在草稿的齐备提示后用「确认后改过需求」标出确认失效。已交付和已取消任务在 Pi 中提示使用 `knit_task` 的 `use` 动作并省略 `taskId`，命令型宿主提示 `knit context --unuse`。

`knit context [任务]` 默认输出完整纯文本。`--json` 返回 `discussion`、`status`、`supplement` 和 `pitfalls` 四个字符串，空块为空字符串。指定任务无法读取时仍返回讨论规范和讨论环节的避坑分区，`status` 说明任务 ID 和错误详情。Pi 用该命令取得分块。在工具模式中，JSON 和纯文本入口共用已交付任务的提交摘要缓存。Pi 会话的上下文摘要随自定义消息保存在当前分支。Antigravity、WorkBuddy 和 Qoder 则由钩子按第 5 节做增量注入。`knit context --use <任务>` 和 `--unuse` 在钩子宿主中只刷新动态状态摘要，不清除已发送的规范或指引摘要。选中任务无法读取时，钩子保留选择，报告错误并附上尚未发送或有变化的讨论规范、避坑分区和宿主指引；错误未变时不再注入。

WorkBuddy GUI 的 `PATH` 可能优先使用内置 Node 22。WorkBuddy 与 Qoder 的钩子脚本优先使用宿主已有的 `PATH`，再补入用户级工具、版本管理器和 Homebrew 目录。CLI 启动时检查 Node 版本；低于 24 时在读取钩子输入前交回启动脚本。找不到 `knit`、`node` 或版本过低时，脚本通过登录 shell 重试。`sh`、`bash`、`zsh`、`ksh` 可直接使用，其他 shell 或未设置 `SHELL` 时使用 `/bin/sh`。自定义安装可通过登录配置或 shims 提供 Node 24 以上和 `knit`。这些路径调整只作用于钩子进程。

WorkBuddy 作为桌面 GUI 主会话宿主，全程降级使用自身工具与原生子 Agent 完成实现和检查，仅通过 Bash 调用 `knit task`、`knit context --use <任务>`、`knit task close` 与 `knit deliver` 管理任务与交付。WorkBuddy 桌面沙箱会拦截后台派发的外部 CLI 执行者（实测 `pi` 报 `Brokered program policy check unavailable`），因此 `PreToolUse` 钩子直接拒绝 `knit run start` 并提示改用 WorkBuddy 原生工具与子 Agent，或在普通终端、Pi、Antigravity 中派发外部执行者。

Qoder 桌面主会话使用自身工具与原生子 Agent 完成实现和检查，通过 Bash 调用 Knit 管理任务与交付。`PreToolUse` 拒绝 `knit run start`，需要外部执行者时提示用户在普通终端、Pi 或 Antigravity 中派发。

Antigravity 主会话通过 `run_command` 调用 Knit CLI。`knit run start <任务>` 成功后，主会话立即用后台 `run_command` 运行 `knit run wait <任务>`，本轮推进停止后，后台命令唤醒会话并给出最终结果。

`knit init --pi` 生成项目入口 `.pi/extensions/knit.ts`。Pi 加载扩展时，入口先检查 `KNIT_PI_EXECUTOR=1`，执行者直接返回。主会话沿 `PATH` 上的 `knit` 符号链接找到同包的 `dist/adapters/pi/bridge.js`；遇到包装脚本时，通过 `knit --pi-bridge-path` 查询其安装路径。入口将项目根目录传给包内桥接，工具、上下文缓存、运行提示与通知都在该项目的会话中工作。

Pi 桥接有 3 个工具：

| 工具 | 动作 |
| --- | --- |
| `knit_task` | new（传 `title`，可选 `workflow`、`slug`、`verification`、`priority`、`parent`、`dependsOn`）、use、ready、close、show（传 `taskId` 查看详情）、cancel（传 `taskId` 与非空 `reason` 取消并归档）、list（可选 `archive`、`grep` 和 `limit`） |
| `knit_run` | start（连续推进任务，`step: true` 仅派发下一个环节。首环节可选 `model`、`thinking`、`instruction`、`stage` 和 `fresh`。并行审查裁决时，`instruction` 给出修改清单，`stage` 对应 CLI 的 `--stage`，指定裁决目标环节）、status、cancel（可选 `runId`，对应 `--run=<执行 ID>`） |
| `knit_deliver` | 预览、交付 |

- 工具的声明不随流程配置变化。
- 桥接通过 `PATH` 上的 `knit` 执行各工具动作，并返回命令输出。Pi 的 `knit_run` 工具说明和派发成功回执都要求主会话只继续派发本批已确定的其余独立任务，本批派完即结束当前轮。已派发的实现、验证等工作由对应执行者完成。主会话收到完成通知或用户新消息后再继续，等待期间不轮询 `wait` 或 `status`。
- 工具的每个动作都要写明任务 id，不从“当前任务”里取。Pi 的 `use` 把选中的任务写在 Pi 会话记录里，只决定每轮注入显示哪个任务。用 `new` 建的任务不自动选中，选中哪个只由 `use` 决定：一次建一批任务时，选中的不会被新建的换掉。
- `knit_run` 派发成功后，发起会话启动 `knit run wait <任务>`。通过 Pi `bash` 派发时，桥接从 Shell 语法树识别任务 ID（支持环境变量赋值和 `env` 前缀），按 `toolCallId` 关联调用与成功回执。同一机制也覆盖 `codemode` 内的 `tools.bash`。外部终端和用户手动 `!` 命令没有这对工具事件。
- 派发成功后，桥接调用 `ctx.ui.setWidget("knit", lines, { placement: "aboveEditor" })`，在 Pi 输入框上方固定显示任务 ID、当前环节和从派发成功起算的分钟数，续派时同时显示累计环节数，例如 `Knit: 执行中 k-9f53fcd7cbe6 审查（<1m）`。后台执行和 Rex 窗格使用同一格式。多个任务并发时，单行显示总数和各任务的 ID、时长。等待结束或成功取消整批时立即移除对应任务。最后一个任务移除或会话关闭时，桥接调用 `ctx.ui.setWidget("knit", undefined)` 清除提示并停止计时。宿主缺少 `ui` 或 `setWidget` 时跳过展示。
- 会话重开后，首次读取已选任务上下文时，桥接复用状态块中的 `正在跑:` 或 `正在启动:` 行恢复显示。运行时长从行内的开始时间起算，启动中缺少时间时从首次看到该执行起算。后续上下文刷新会更新或移除这项显示。本会话正在等待的任务始终只显示一次。时钟刷新使用不阻止进程退出的定时器，只在显示任务期间每 15 秒刷新一次，无需轮询 CLI。
- 等待返回后，桥接以 `deliverAs: "steer"` 和 `triggerTurn: true` 把 `knit.run-ended` 发回原会话。空闲时开启新一轮，忙时由 Pi 在当前工具批次结果全部返回后消费。通知的 `details` 含任务 ID 和唯一通知 ID。桥接在内存中保留消息，收到对应的 `message_end` 即移除。中止或压缩清空队列后，桥接检查当前分支，仅对缺失的通知补发一次。Pi 自动压缩会继续消费原队列，此时等当次运行结束再核对。
- Pi 1.8.0 的发起会话在本轮推进结束或取消时，通过 `pi.appendUsage()` 登记所有已结束执行的用量，包括前置环节。`kind` 为 `knit`，`note` 依次写任务 ID、环节 ID 和运行 ID。Pi 执行者保留原生模型及费用，工具和摘要使用 `Tools/summaries` 分组。Antigravity 使用 `antigravity` 和实际模型名，模型未知时使用 `default`，费用各项填 `0` 表示缺少美元报价。输入、缓存和输出各计一次，思考 token 归入输出明细。
- 用量进入 Pi 会话统计、`/session` 的模型分组及底部费用栏。桥接按运行和模型核对会话中已有的记录。压缩或中断后补发通知沿用原消息，缺少 `appendUsage` 或可用日志时仍正常发送唤醒卡。
- 一次派发启动一次等待。跨越多个环节时，等待结果和唤醒通知展示经过的环节链、最终结论、可用报告路径及下一步。并行审查全员入账后列出各成员的结论或失败原因及已有报告路径。若剩余 worker 都已意外退出，`wait` 返回异常状态和 `run cancel` 提示。通过 Pi 工具或 Shell 成功取消整批时停止等待，单成员取消或取消失败时继续等待。会话关闭或重载时终止等待进程并清空待确认通知，之后可从任务上下文或 `status` 查看结果。
- `task.md` 正文、`plan.md`、`design.md`、项目规范和 `workflow.yaml` 都是普通文本，主会话用普通的读写工具直接改；格式在 `task ready`、`standards list` 和 `workflow validate` 时校验。
- 用户可以全程在会话里讨论。什么时候问用户要不要建任务、建了之后怎么确认和开始实施，只写在内置讨论规范里；工具说明和注入的结尾提示不重复这些规则。`knit_task` 的说明只写每个动作做什么、要什么参数、返回什么：`new` 建一份草稿，返回标题、编号、`task.md` 路径、`draft` 状态及当前会话是否选中，不改变当前任务选择，失败时返回原因。主会话随后用普通读写工具把已讨论清楚的需求写入 `task.md`。Knit 不解析用户消息来自动建任务。
- `task new --workflow <名称>` 指定工种，省略时记录当前 `defaultWorkflow`，没有流程文件时记录 `feature`。每次成功调用 `task new` 都创建一份独立的草稿，包括同一轮中分别创建的多份草稿。Pi、Antigravity、WorkBuddy 和 Qoder 的建草稿入口向 CLI 传入宿主与会话标识，CLI 逐份返回标题、编号、`task.md` 链接、`draft` 状态及选择情况。
- 通过 Pi 的 `knit_run` 工具派发时，`start` 动作传递宿主与模型环境。通过 `knit_deliver` 或 `bash` 交付时，主会话按第 8 节记录用户授权。预览可直接执行。
- 桥接用 `knit context [任务] --json` 更新第 5 节的系统段与动态消息。未选中任务时，状态块提示用 `knit_task` 查看和选中。任务读取失败时保留选择，通过状态块给出原因。若 CLI 自身运行失败或返回无效分块，桥接从当前可见的系统消息恢复上次讨论规范，并在动态消息中说明故障。成功返回的空讨论块会清除该系统段。`knit.context` 的 `details` 记录版本和该条消息提供的动态块摘要。同一分支内容仍可见且摘要相同时，桥接跳过追加。

### 9.1 Pi 通知标题

Pi 会话中的 Knit 通知使用下列英文标题，保留大写和方括号。标题标明主会话为何收到通知，正文说明该接手的具体事项。

| 标题 | 用途与启用场景 | 进入模型上下文 | 主会话空闲时自动开启一轮 |
| --- | --- | --- | --- |
| `[KNIT WAKE]` | 主会话需要接手。已用于执行结束事件 `knit.run-ended`，包括整批审查等待裁决和等待出错 | 是 | 是 |
| `[KNIT HINT]` | 只给用户看的界面提示，预留到有具体使用场景时启用 | 否 | 否 |
| `[KNIT FYI]` | 供主会话以后参考的知会，预留到有具体使用场景时启用 | 是 | 否 |

`knit.run-ended` 的渲染器在 Pi 卡片顶部显示一次 `[KNIT WAKE]`，其下显示消息的完整 `content`。模型从同一条消息读到这份正文。重开历史会话时，渲染器沿用已保存的正文。发起会话忙时，Pi 在当前工具批次的结果全部返回后消费通知。补发使用原消息和原 `notificationId`。`knit.context` 随当前轮提供隐藏上下文。

正文先写任务标题和 ID，再写环节、执行 ID 和结果，接着写主会话下一步，最后给出本机可读的报告或诊断位置。实现正常返回写“正常结束”，审查结论为 `pass` 写“审查通过”。有明确验证结果时，在结论后摘一条本次报告里的实测内容，如命令与输出、命名用例的结果或含失败和跳过数的测试计数。报告只有结论、只列了待运行的命令，或找不到可核对的依据时，省略依据行。卡片在后台 `wait` 返回时使用本批执行记录和已有报告生成。

并行审查每批一张卡，先给出批次结果和接手动作，随后逐位列出审查者、结论或失败原因，并在该成员下方列出其可用报告。结论有分歧时，由主会话核对各份报告并裁决，通过下一次 `knit_run` 的 `instruction` 传达裁决。执行已记为失败时，卡片写明记录里的原因和实际的下一步。进程已退出且尚未结算时，卡片提示主会话核对诊断并用 `knit run cancel <任务 ID>` 结算。

报告读不到时，卡片列出可用的 `worker.log`、会话记录或窗格。缺少诊断位置时，可按任务 ID 运行 `knit run status <任务 ID>` 核查。等待命令自身报错时，写“尚未收到执行结果”、状态查询命令和原始错误。任务标题或环节可从成功派发的回执取得，回执缺失时使用任务 ID。

以下是 `greet` 任务单次审查通过时的通知。

```text
[KNIT WAKE]
任务：greet 支持自定义问候语（k-9f53fcd7cbe6）
审查（pi，r-1c8db8635ae7）：审查通过
依据：node --test → tests 2 / pass 2 / fail 0，退出码 0，符合要求。
主会话下一步：核对之后运行 knit_task action=close taskId=k-9f53fcd7cbe6 result=<总结>
报告：.knit/.runtime/runs/r-1c8db8635ae7/report.md
```

## 10. 用 Knit 开发 Knit

1. 管理本仓库的是安装版（`npm run pack:install` 装到全局），桥接调用安装版。工作区的 `dist` 可以随意重建。
2. 升级安装版是显式的一步，在一个任务交付之后做。
3. 核心文件和宿主入口的模板在 `assets/templates/`。Pi 桥接正文在 `src/adapters/pi/bridge.ts`。只改桥接正文时，升级 Knit 安装包，重新启动 Pi 即加载新版。入口模板或项目配置有变更时，在主检出运行 `knit upgrade` 更新项目副本。可用 `--dir <目录>` 选择项目，首次启用宿主时加上 `--pi`、`--agy`、`--workbuddy` 或 `--qoder`。缺少 `.knit/` 的项目先运行 `knit init`。内置规范位于 `assets/standards/`，按目录自动发现，安装版升级后，下次读取规范就使用新版本。
4. 测试只在临时目录里建夹具，不读本仓库的 `.knit/`、`.pi/` 和 `AGENTS.md`。测试夹具优先通过应用层入口和只读模板仓库复制构造，减少重复启动 CLI 与 `git init` 子进程。
5. 交付不依赖 `AGENTS.md` 或任何规范文件的摘要。
6. 普通 `knit init` 只补齐核心和本次显式指定的宿主模板。`knit upgrade` 和 `knit init --force` 还处理已有 Knit 桥接的宿主。Pi 的扩展文件或 Antigravity 的任一 Knit 插件模板存在即可识别。WorkBuddy 和 Qoder 依据各自的 `knit-hook.sh`，或共享 `settings.json` 中运行本宿主脚本的 `SessionStart`、`UserPromptSubmit`、`PreToolUse` 命令识别。显式普通安装保留已有设置，并提示用 `knit upgrade --<宿主>` 合入缺少的钩子。Antigravity 执行者可以读取这两个桌面宿主目录中的文件，两个目录都受写保护。
7. `knit upgrade` 先读取所选文件，算出全部变更，再把待改写的原件按项目相对路径备份到 `.knit/.runtime/backups/<时间>/`。配置或共享设置的 JSON 语法损坏时，命令报出路径并在写入前退出，可手工修复后重试。升级逐项报告补齐、更新、合并和保留的文件，以及备份位置。

   - 已安装或指定的宿主取得新版桥接。共享 `settings.json` 只更新或补齐上述三个事件中 Knit 自己的命令。其他顶层设置、权限和事件均保留。Knit 条目需要更换 matcher 时，同组用户钩子仍按原顺序使用各自的 matcher。
   - `.knit/config.json` 按现行配置 schema 逐字段保留合法值，补齐模板中的缺省值，清理未知字段，用模板缺省替代无效字段。摘要列出新增、清理、替换的键路径和备份原件的位置。`.knit/.gitignore` 保留用户原有行，按模板顺序追加缺少的忽略条目。
   - `.knit/workflow.yaml` 和四份角色文件保留项目原文，缺失时从模板补齐。最后校验流程。校验失败时已完成的升级仍生效，命令逐行报告问题并返回退出码 1。按行号修正后可用 `knit workflow validate` 核对。再次升级时，内容已符合要求的文件保留原文。

8. `knit init --force` 先按同一路径规则备份所有待改写的原件，再将全部核心模板及已启用或显式指定的宿主模板恢复出厂，包括项目配置、`.knit/.gitignore`、工作流、角色文件和整份共享宿主设置。项目规范和已有任务保留原文。

## 11. 不做与延后

| 不做的功能 | 当前做法 |
| --- | --- |
| 通用锁子系统 | 同一任务一次派发一个环节，派发和结算使用任务短锁（第 7 节）。 |
| 按快照逐路径恢复 | 用 Git 恢复文件，用 Worktree 前后快照核对改动。 |
| 审查凭据封存、按会话写操作追溯改动 | 审查结论写入 `record.json`，手工编辑可从 Git 差异核对。独立 Worktree 按前后快照对比记录，项目当前检出按报告 `changedPaths` 与前后快照的交集记录。 |
| 审查者改动后强制再审 | 审查者修复后自行验证，交付预览单列审查改过的文件。 |
| 交付中间状态机、分开提交任务档案与代码 | 在交付所在检出一次提交任务改动和归档（第 8 节）。 |
| 分支绑定及 `adopt`、`rebind` | 独立 Worktree 模式按约定位置找 Worktree 和分支，其余任务在主检出的当前分支交付。 |
| 交付文案格式检查、提交前凭据扫描 | 智能体按交付规范写提交说明，项目可用 Git hook 扫描凭据。 |
| SQLite 元数据库 | 任务状态与执行记录保存在 `task.md` 和 `record.json`。 |
| 规范候选与审阅回执 | 遇到不确定的规则直接问用户。 |
| 独立输入草案、区分澄清与变更 | 在 `task.md` 写需求，确认后修改需求回到 `draft`。 |
| `order`、`task next`、`task order` | 任务按优先级和创建时间排序。 |
| `gc`、`storage`、`locks`、`unlock`、`doctor`、`session` | 成功交付时按第 8.2 节清理过期运行目录。 |
| `AGENTS.md` 受管块、`knit start` | 直接启动宿主，通过第 9 节的宿主桥接接收规范。 |
| 流程编辑子命令、`knit_workflow`、无效配置降级 | 直接编辑 `workflow.yaml`。配置无效时拒绝派发并指出行号。 |
| 无任务的 `knit run check --scope <路径>` | 临时检查交给宿主自己的子智能体。 |
