# 文档索引

开发入口是 [AGENTS.md](../AGENTS.md)。任务在 [.knit/tasks/](../.knit/tasks/)，流程在 [.knit/workflow.yaml](../.knit/workflow.yaml)。安装包提供[通用规范](../assets/standards/)，项目维护自己的[协作约定与避坑清单](../.knit/standards/)。

## 现行设计

只有 [design/DESIGN.md](design/DESIGN.md) 一份，共 11 节：

- 第 1 节「要做的事」：Knit 只做的五件事和四条原则。
- 第 2 节「目录布局」：项目里的文件和目录，以及 `config.json` 的字段。
- 第 3 节「任务资料」：`task.md`、任务的状态和 `record.json`。
- 第 4 节「规范」说明内置资源、旧副本迁移、项目规范的写法和避坑分区的选取。
- 第 5 节「交接」：给主会话和执行者各传什么、放在哪里、字节上限。
- 第 6 节「流程与角色文件」：`workflow.yaml` 的字段、下一步怎么推、角色文件的位置。
- 第 7 节「执行」：派发、Rex 窗格、返工和执行目录里的文件坏了怎么恢复。
- 第 8 节「完成与交付」：完成的条件，交付的预览、归档和提交。
- 第 9 节「命令与工具」：命令行和桥接的三个工具、每轮注入什么。
- 第 10 节「用 Knit 开发 Knit」：安装版、模板来源和 `knit init --force` 的行为。
- 第 11 节「不做与延后」列出不提供的功能及其替代做法。

## Agent 接入

新增主会话宿主或工作流执行者时，可按角色查阅协议探针、适配器入口、工作流示例和实机验收场景。[Agent 接入规范](AGENT-INTEGRATION.md)

## Rex 窗格

Rex 的会话选择、开关窗格、进程等待和 Pi 扩展接口见 [Rex 窗格实测](research/REX-PANE.md)。

## 验证记录

按平台和客户端查阅流程演练、验收结论、未验证范围及原始记录的 Git 提交。[验证汇总](VALIDATION.md)
