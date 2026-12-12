# Knit

Knit 管一个项目的开发周期。它记录任务的需求、可验证的完成条件和进度，保存并按环节提供项目规范，为执行者准备当前环节所需的资料，在主会话里提供项目上下文和任务操作入口。用户授权交付后，Knit 归档任务，项目使用 Git 时再把该任务的改动提交成一次提交。

## 现在的情况

主会话已接入 Pi、Antigravity CLI、WorkBuddy Desktop 和 Qoder 桌面端，工作流可派发 Pi 或 Antigravity CLI。项目尚未发布到 NPM（`private: true`），目前没有 LICENSE。[平台验证记录](https://github.com/6spot/knit/blob/main/docs/VALIDATION.md)

## 安装

从源码一键打包安装（需要 Node.js >=24 和 npm）：

```sh
npm run pack:install
knit --version
```

在仓库根目录执行。脚本先通过 `npm ci --include=dev` 按锁文件重新安装依赖，再由 `npm pack` 的 `prepack` 构建，生成并保留根目录的 `knit-<版本>.tgz`，最后从 tgz 安装到 npm 全局位置并校验安装版本。需要下载依赖；任一步失败会停止并返回非零退出码。重复执行会更新该位置已安装的 Knit。

已有项目运行 `knit upgrade` 刷新桥接、合并配置并校验定制流程。升级会补齐缺失的内置角色文件，并更新 `.knit/agents/` 下与同一角色旧版原件一致的文件。仅有 CRLF 与 LF 差异的当前版保持原样。自定义角色会保留并单独列出，角色文件或目录是符号链接时跳过。

`knit init` 只补齐缺失模板。要将全部核心模板和已启用或指定的宿主模板恢复出厂，运行 `knit init --force`，其中包括 `config.json`、`.knit/.gitignore`、流程、角色文件和共享宿主设置。升级与重置都会先将待改写的原件备份到 `.knit/.runtime/backups/<时间>/`。

指定安装位置（例如使用用户目录，避免全局目录权限问题）：

```sh
npm run pack:install -- --prefix "$HOME/.local"
export PATH="$HOME/.local/bin:$PATH"
knit --version
```

默认安装也需要 npm 全局命令目录在 `PATH` 中；脚本完成后会打印安装入口。此脚本安装 Knit CLI；运行 Pi 前还需安装并配置本机 Pi CLI。

只打包或在其它项目中局部安装时，可继续使用：

```sh
npm ci --include=dev
npm pack
# 在目标项目目录中执行，路径替换为生成的 tgz
npm install /path/to/knit-0.1.0.tgz
./node_modules/.bin/knit --version
```

## 开始用

1. 在项目里运行 `knit init` 生成核心文件。首次启用主会话桥接时，按客户端运行 `knit init --pi`、`knit init --agy`、`knit init --workbuddy` 或 `knit init --qoder`。选项可以组合。
2. 在 `.knit/workflow.yaml` 定义原子 `stages` 与各工种 `workflows`（模板内置 `feature`、`bugfix`、`refactor`、`investigate`，由 `defaultWorkflow` 指定默认工种，建任务时可用 `--workflow` 选择），并在环节用 `agent` 指定执行者。Pi 的 `model` 写成 `provider/模型`，`thinking` 可取 `off`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`，派发时依次取命令行覆盖、环节或执行器、流程顶层、主会话中首个有值的设置。Antigravity 使用自己的模型 ID，模型及思考等级取命令行覆盖或环节、执行器配置，缺省时由 `agy` 决定。
3. 运行 `knit workflow validate` 校验流程文件，有问题时逐条给出行号。首次接入、换机器或升级客户端后，可运行 `knit workflow validate --env` 一次查看 Node、项目配置、Git 初始提交和流程所用执行者的派发条件。
4. 在选定的客户端打开项目。Pi 加载项目扩展后提供 `knit_task`、`knit_run`、`knit_deliver` 三个工具，Antigravity、WorkBuddy 和 Qoder 通过项目钩子与 CLI 接入。主会话从第一轮起即可按 `discuss` 规范讨论需求。什么时候建任务、怎么确认需求和开始实施，按内置讨论规范处理。新建的任务是草稿，不改变当前选择。

在 Qoder 桌面端打开项目后，选择默认主 Agent（`agent:default`）。只有它会加载项目的 `.qoder/settings.json`。在聊天窗口用 Qoder 自身工具与原生子 Agent 完成实现和检查，通过 Bash 选择任务、预览交付并在用户授权后交付。钩子会拒绝 `knit run start`。需要外部执行者时，在普通终端、Pi 或 Antigravity 中运行该命令。[宿主协议与验证范围](docs/AGENT-INTEGRATION.md)

Knit 自动扫描安装包 `assets/standards/` 下的 `.md` 文件提供内置规范（当前包括讨论、任务编写、任务拆分、工程规范和交付五份），升级安装包即可生效。`knit standards list` 列出 `knit:standards/` 标识的内置规范，以及 `.knit/standards/` 下的项目规范。

项目避坑清单用一个文件 `.knit/standards/pitfalls.md`。二级标题 `## 通用` 对所有环节生效，`## implement, review` 对列出的环节生效。每条经验用三级标题。主会话和执行者只收到通用和当前环节的条目。

派发 Pi 执行者时，主会话的模型从 `PI_PROVIDER`、`PI_MODEL` 读取，思考等级从 `PI_REASONING_LEVEL` 读取；桥接的 start 则从当前的 `ctx.model`、`ctx.thinkingLevel` 取值。不在 Pi 会话里时，要在流程里配置模型或加 `--model`，思考等级仍可不指定。Pi 会按模型能力收窄思考等级。

默认情况下，Knit 为派发的任务创建独立 Git 工作树和任务分支。要在自己选好的分支上工作，可在 `.knit/config.json` 中设置 `"worktree": { "enabled": false }`，或在具体工种上设置 `worktree: false`（例如模板中的 `investigate` 只读调研工种直接在当前检出执行）。新任务的执行者可以读取当前检出中未提交的文件，实现、审查和交付都在这里进行。交付前用 `knit deliver <id> --preview` 核对分支、待提交文件与只读风险提示。已有执行记录的任务沿用首次派发的位置。

## 命令

```text
knit init                        生成项目的流程、角色文件和配置
knit upgrade                     升级桥接、配置和内置角色，保留项目流程与自定义角色
knit workflow show               显示流程、工种和每个环节的配置
knit workflow validate           校验流程文件，有问题时逐条给出行号
knit workflow validate --env     流程有效后只读检查本机派发环境，列出问题和修复建议
knit task new [--workflow <工种>] 创建一个任务草稿
knit task list [--archive] [--json] 列出任务（--archive 改列已归档任务，--json 输出结构化结果）
knit task show <id> [--json]     显示任务详情和执行历史
knit task ready <id>             确认一个任务的需求
knit task close <id>             把一个任务记为完成，并写下结果
knit task cancel <id> [--preview] [--json]  预览清理范围，或取消任务并归档
knit standards list [--json]     列出内置规范、项目规范和避坑分区
knit standards pitfalls <stage>  查看通用区和适用于该环节的避坑条目
knit standards record --section <分区> --title <标题> --body <正文>    新增或补充条目
knit run start <id> [--step]     默认连续推进工种流程直到停机条件（--step 仅运行下一个环节）；后台执行，命令立即返回
knit run status <id> [--json]    显示任务当前或上一次执行、协调状态及下一步
knit run wait <id>               等待本轮连续推进停机（跨过环节切换间隙），输出经过的环节链、结论和下一步
knit run cancel <id>             停止后续推进并取消正在跑的执行，记为失败；后台进程已退出的也用它结算
knit context [id] [--json]       每轮的讨论规范；指定任务时追加状态、下一步和当前环节的补充规范
knit deliver <id> [--preview]    预览（含疑似削弱门禁等只读提示）或交付已完成任务：归档；Git 仓库里再提交一次
knit help                        显示帮助
```

`knit run start <id>` 还支持 `--model`、`--thinking`、`--instruction`、`--stage` 和 `--fresh`（均仅覆盖首环节）。Pi 桥接工具 `knit_task` 的 `new` 支持 `workflow` 参数，`knit_run` 的 `start` 对应支持 `step`、`model`、`thinking`、`instruction`、`stage` 和 `fresh`。`knit workflow show` 按工种和环节显示执行者、模型与思考等级。

## 仓库里有什么

```text
AGENTS.md          开发协作入口
src/               CLI、契约、领域、用例、适配与基础设施
assets/standards/  安装包内置规范（自动扫描加载）
assets/templates/  knit init 的流程、角色、配置和各宿主桥接模板
test/              单元测试与隔离集成测试
scripts/           构建、打包检查、本地安装与内置规范盲测脚手架（eval/）
.knit/             当前任务、流程配置、规范与运行资料
.pi/extensions/    项目级 Pi 桥接
.agents/plugins/   项目级 Antigravity 插件
docs/
  README.md        文档索引
  design/          现行设计
  research/        Rex 窗格接口与实测
  VALIDATION.md    流程演练、平台与客户端验证汇总
```

## 接着读

- [AGENTS.md](https://github.com/6spot/knit/blob/main/AGENTS.md)：开发协作入口。
- [docs/README.md](https://github.com/6spot/knit/blob/main/docs/README.md)：文档索引。
- 新增主会话宿主或执行者时，按角色查阅接入流程和验收场景。[Agent 接入规范](https://github.com/6spot/knit/blob/main/docs/AGENT-INTEGRATION.md)
- [docs/design/DESIGN.md](https://github.com/6spot/knit/blob/main/docs/design/DESIGN.md)：现行设计。
