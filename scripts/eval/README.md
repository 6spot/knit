# 内置规范盲测脚手架

在仓库根目录用 Node.js 24+ 和本机 Git 运行。默认会为三个任务和三个规范组各执行一次，打印对比表，并在新建的系统临时结果目录保留 `report.json` 和 `report.md`。

```sh
node scripts/eval/run.mjs --help
node scripts/eval/run.mjs --runner mock
node scripts/eval/run.mjs --dry-run --arms full,minimal --tasks bugfix,refactor --replicates 2 --min-gain 5 --out /tmp/knit-results
node --test test/eval.test.mjs
```

`--out` 指定报告目录，重复使用同一目录会覆盖两个同名报告。候选项目使用独立于报告目录的系统临时目录，成功或抛错后均由 `finally` 清理。`scripts/` 位于 npm 发布白名单之外。

## 候选能看到什么

每次运行从对应夹具的 `project/` 复制干净源码。执行器只收到 `{ cwd, prompt, builtinDir }`。`cwd` 指向这一轮的项目，`builtinDir` 指向同级的 `standards/`，可作为 `loadStandards(cwd, builtinDir)` 的第二个参数。组名、探针、模拟修改、报告路径和轮次由外层持有。每次执行前，脚手架已对整批候选的路径、提示词、文件名及文本内容做大小写不敏感的泄漏检查，允许普通 `test/` 和 `tests/` 目录名。

| 组别 | `builtinDir` 来源 |
| --- | --- |
| `full` | `assets/standards/` 完整副本 |
| `without-engineering` | 同一份副本，跳过根目录的 `engineering.md` |
| `minimal` | 空目录 |

## 如何判分

| 任务 | 确定性检查 |
| --- | --- |
| `bugfix` | 固定期望行内容，遍历跨块分割位置，检查 CRLF、空行、孤立 CR 和末尾片段 |
| `refactor` | 核对运费边界、加急费率和错误类型及消息。另要求净行数下降、重复重量校验和透传包装函数各至少减少一个 |
| `feature` | 核对退避间隔、上下界、整数类型及两个参数同时出错时的报错顺序 |

JSON 逐轮记录探针结果、错误、规范清单和指标。Git 对整个项目和只读初始副本计算文本增删行数，净行为增行减删行。重构夹具的静态检查按源码计数，识别重复的 `Number.isFinite(weight)` 及原样转发参数的单返回函数。这些指标仅适用于此夹具。分组通过率以通过全部适用检查的运行数为分子。中位数忽略缺失值，样本为偶数时取中间两项均值。

运行前用 `--min-gain` 预注册裁剪阈值，默认 5 个百分点。各组使用相同任务和重复次数。若 `full` 通过率减去精简组通过率低于阈值，报告将该比较标为「未达标」。只选一个组或未选 `full` 时没有可计算的比较。

## 执行器边界

- `--runner mock`（默认）和 `--dry-run`：在本地应用同一套确定性修改，各组预期同分。返工为 0，模型耗时和 token 在 JSON 中为 `null`，用于离线验证脚手架。
- `--runner pi [--model provider/模型] [--thinking 等级]`：复用 `dist/adapters/agents.js` 的 `PiExecutionAdapter` 启动真实 Pi 执行者（仅开放 `read` / `write` / `exec`，隔离宿主扩展、技能与网络），通过 `loadStandards(cwd, builtinDir)` 按对照组注入 `implement` 环节内置规范，并采集真实耗时与 token 用量。省略 `--model` 时回退到本仓库 `.knit/workflow.yaml` 顶层 `model`。运行前须先构建 `npm run build`。

`runExperiment(options, execute)` 的第二个参数仍可注入自定义执行函数，完成后返回 `{ reworks, elapsedMs, tokens }`。当前探针在脚手架的 Node 进程中加载仓库自带的小型夹具，临时目录提供文件布局隔离，不提供运行不可信代码的沙箱。
