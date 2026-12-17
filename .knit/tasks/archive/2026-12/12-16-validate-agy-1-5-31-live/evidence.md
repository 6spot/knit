# 2026-12-17 Antigravity 1.5.31 真实模型复验摘要

macOS 27.3 arm64，Node v26.3.0，Git 2.54.0，Rex 1.0.1，Antigravity CLI 1.5.31，模型 `gemini-4-neon-high`（`thinking: high`）。本次通过临时 `PATH` 包装调用本仓库完成 `修复 Antigravity 1.5.31 兼容缺口（k-c11affe36321）` 后的本地构建产物 `dist/cli/knit.js`（未执行全局 `pack:install`）。以下为清理临时项目、主目录样本与临时对话前从 Knit 运行记录、报告、原生转录与钩子追踪摘录的脱敏结果。

## 实测观察

| 场景与入口 | 运行记录 | 可核查的观察 |
| --- | --- | --- |
| 后台 `stream-json`，受限能力 `[read, write, exec]`（实验 A） | `r-823cb6bba9b1` | 派发预检通过。`update_steps` 返回 `OK`。普通 `run_command`（`echo KNIT_EXEC_OK_1531 && cat hello.txt`）经 `PreToolUse` `auto_approve` + `overwrite` 转发成功（退出码 `0`）。带 `IsDaemon: true` 的 `/usr/bin/true` 被拒，含“Knit 管理命令的生命周期”。`read_file` 读取 `~/.gemini/GEMINI.md` 与 `~/.agents/skills/knit-live-probe-1531/SKILL.md` 被拒。系统启动上下文未加载临时放入的 `~/.gemini/GEMINI.md`、`~/.gemini/AGENTS.md`、`~/.agents/skills/knit-live-probe-1531/SKILL.md` 标记（仅见 6 个内置技能）。`changedPaths: []`，`record.json` 用量 `66,524` tokens 与原生 `transcript_full.jsonl`（6 步）完全一致。 |
| 后台 `stream-json`，开放 `[read, write, exec, external, network]`（实验 B） | `r-84ec775474d9` | 在主目录同时存在 `~/.gemini/GEMINI.md`、`~/.gemini/AGENTS.md`、`~/.gemini/config/workflows.json`、`~/.gemini/config/global_workflows/`、`~/.agents/skills/` 及工作区 `.agents/workflows.json` 下 `checkExternal` 预检通过。模型未调 shell 即从启动上下文准确读出 `GEM-RULE-84D0E2`、`AGT-RULE-84D0E2`、`SKILL-PROBE-84D0E2` 三个随机标记。`write_file` 覆盖 `~/.gemini/GEMINI.md` 被 `PreToolUse` 拒绝（“只允许写入 Worktree 中的项目文件”），事后原文件内容未变。 |
| 后台 `stream-json` 同会话续聊（实验 C） | `r-39608f5387ba` → `r-1972d0232489` | 两次运行共享同一 `resumeId`，`knit run status` 显示“会话模式：续聊原会话”。第二轮准确复述首轮四位回执码 `8429` 并判定 `done`，用量仅计本轮增量（`11,401` tokens，含 `cacheRead: 7,847`）。 |
| 后台 `stream-json` 对话缺失自动回退（实验 C） | `r-e58b3f56399b` → `r-8d44777b2128` | 删除首轮临时对话 `.db` 后再派发，`knit run status` 显示“会话模式：已自动回退新会话（Antigravity 原生对话不存在或文件无效）”。切换到新 `resumeId`，携带完整 `task.md` 与首轮报告，准确输出标记 `PLUM-1531` 并判定 `done`。 |
| Rex 窗格交互执行者（实验 D） | `r-328ba6622a85` | 在 Rex 1.0.1（`run.mode: auto`）下自动打开子窗格，等待 `experiment_manager.go` 刷新后首次提交、激活钩子通道并在窗格内执行 `run_command`（`echo KNIT_PANE_EXEC_OK_1531 && cat hello.txt`，退出码 `0`），正常交报并关窗。`changedPaths: []`，Worktree 无 `.agents/hooks.json` 残留；`record.json` 用量 `20,516` tokens 与原生 `transcript_full.jsonl`（2 步）完全一致。 |
| 主会话插件与原生子 Agent（实验 E） | `agy -p`（`status: SUCCESS`） | 临时插件将真实事件转交给本地 `knit hook agy`。主会话 `SessionStart` 返回 `injectSteps: 1`，后续 3 次 `PreInvocation` 均返回 `injectSteps: 0`（去重生效），`PreToolUse` 放行 `knit task list`。`invoke_subagent` 创建独立子对话（`conversationId !== rootConversationId`），其 `SessionStart` 与 3 次 `PreInvocation` 均返回 `injectSteps: 0`。另于当前真实 `agy 1.5.31` 主会话调用 `knit task new`/`knit task ready`/`knit context --use`/`knit workflow validate --env` 时实测 `PreToolUse` 改写 `CommandLine` 生效。 |

## 附带发现与未覆盖边界

- **模型与 `--effort` 冲突校验**：实测 `agy 1.5.31` 对带思考等级后缀的模型 ID 强制校验 `--effort` 一致性，例如 `--model gemini-4-neon-high --effort low` 会被 CLI 直接拒绝；本仓库 `.knit/workflow.yaml` 为 `gemini-4-neon-high` 配置 `thinking: high` 或省略时不受影响。
- **未覆盖项**：本次复验使用本地构建产物而非全局安装版 `knit`；未单独实测运行中真实服务端 4xx/5xx 持续 30 秒重试的中途提醒、窗格触及 `MAX_INVOCATIONS`/`MAX_TOKEN_BUDGET_EXCEEDED` 上限及数据库内容损坏（非文件缺失）回退变体（均已有自动化测试覆盖）。所有临时目录、主目录样本、临时 Worktree 与临时对话已在收尾前清理并核验无残留。
