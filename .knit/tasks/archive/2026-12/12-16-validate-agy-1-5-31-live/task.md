---
id: k-62757657b92f
title: Antigravity 1.5.31 真实模型端到端复验
status: delivered
stage: null
workflow: feature
verification: self
parent: null
dependsOn:
  - k-c11affe36321
priority: P2
createdAt: 2026-12-16T09:27:38.414Z
---

## 目标与范围

在 `修复 Antigravity 1.5.31 兼容缺口（k-c11affe36321）` 完成后，使用本次本地构建产物（在临时复验环境的 `PATH` 前置指向本仓库 `dist/cli/knit.js` 的包装入口，暂不执行全局 `pack:install` 以避免混入主工作区无关未提交改动），在独立临时 Git 项目中使用本机真实 **Antigravity CLI 1.5.31** 与真实模型 `gemini-4-neon-high` 完成端到端兼容复验，并将可复现的验收结论更新至 `docs/VALIDATION.md` 与 `docs/AGENT-INTEGRATION.md`。

已确认授权与前提：
- 用户已明确授权调用真实模型 `gemini-4-neon-high`（计入本机账号用量），由主会话直接执行本复验任务。
- 使用本次任务 1 完成后构建的本地 `dist` 产物复验，暂不更新全局安装版，且在验收文档中如实注明“本地构建产物，非全局安装版”。
- 所有真机演练均在隔离的临时 Git 项目和独立测试样本中进行，不污染主仓库工作区，结束后清理临时目录与测试样本。

重点实测场景：
1. **后台 `stream-json` 执行者**：
   - 通过 `knit run start` 后台派发，验证正常交报、结算与用量入账（核对原生转录、运行记录与汇总一致）。
   - 验证同会话返工原生续聊沿用同一对话 ID；移除会话数据库副本后自动回退为完整交接新会话并正常完成。
2. **Rex 窗格交互执行者**：
   - 在 Rex 环境下派发 Antigravity 窗格执行者，验证等待 `experiment_manager.go` 刷新就绪后首次提交、钩子通道激活与身份核验、正常交报结算及用量核对。
3. **`PreToolUse` 命令转发与工具门禁**：
   - 验证 `agy 1.5.31` 下 `broker.ts` 返回 `decision: "auto_approve"` + `overwrite`（带 `KNIT_AGY_REQUEST` 环境变量前缀）转发 `run_command` 正常执行且无权限阻塞。
   - 验证 `update_steps` 被门禁放行、`IsDaemon: true` 常驻命令被门禁拒绝。
4. **外部定制隔离**：
   - 关闭 `external` 能力时，验证执行者无法读取工作区/用户级 `workflows.json`、`~/.gemini/config/global_workflows`、`~/.gemini/GEMINI.md`、`~/.gemini/AGENTS.md` 与 `~/.agents/skills`。
   - 放开 `external` 能力时，验证可读上述文本源且写入仍被沙箱拒绝。
5. **主会话插件与原生子 Agent**：
   - 在 `agy 1.5.31` 主会话中核对 `SessionStart`/`PreInvocation` 首轮注入、续轮去重及 `PreToolUse` 改写 `knit` 命令，并确认原生子 Agent 跳过讨论规范注入。
6. **文档与证据留存**：
   - 在 `docs/VALIDATION.md` 新增本次复验小节，记录日期、系统与 Node/Git/Rex/`agy 1.5.31`/Knit 版本、实际模型、入口、各项观察结果及未覆盖边界；同步更新 `docs/AGENT-INTEGRATION.md` 的验收记录索引。
   - 将脱敏后的运行摘要与证据保存在本任务目录（如 `evidence.md`），不含密钥、凭据或隐私信息。

范围外：
- 不在本任务中修复源码缺陷；若实测暴露新缺陷，立即停测、记录原始现象与证据，并另建修复任务。

## 完成条件

- 动手前已取得用户明确授权调用真实模型，且所用模型、安装版来源与测试环境版本已记录清晰。
- 上述 5 类实测场景均已逐项执行并留下可核查的脱敏证据（如某项因环境受限未覆盖，须在文档与结果中显式标明，不得未核实即下结论）。
- `docs/VALIDATION.md` 已新增本次 `Antigravity 1.5.31` 验收小节，`docs/AGENT-INTEGRATION.md` 索引链接与锚点有效，且仅包含文档与任务留证改动（无源码改动）。
- 所有临时项目、样本文件与测试进程在完成后已清理干净。

## 待澄清

无。

## 相关资料

- `docs/VALIDATION.md` — 核对既有验收小节的写法与必填信息项（版本、平台、模型、入口、观察结果、边界）。
- `docs/AGENT-INTEGRATION.md` — 核对第 4 节验收场景清单与“已有接入的验收记录”索引。
- `.knit/workflow.yaml` — 核对本仓库 Antigravity 环节的模型、思考等级与能力配置。
- `.knit/tasks/archive/2026-12/12-03-live-validation-pi-1-8-agy-1-5-22/task.md` — 参考前一次真机升级复验的记录口径与证据留存方式。

## 结果

已获用户明确授权，在 macOS 27.3 arm64、Node v26.3.0、Git 2.54.0、Rex 1.0.1 下基于完成 k-c11affe36321 后的本地构建产物 dist/cli/knit.js，使用真实 Antigravity CLI 1.5.31 与模型 gemini-4-neon-high 完成全部 5 类端到端复验：1) 后台 stream-json 受限能力下 update_steps 放行、run_command 经 auto_approve + overwrite 转发成功、IsDaemon 与越界 read_file 被拒、关闭 external 时未加载临时 ~/.gemini/{GEMINI,AGENTS}.md 与 ~/.agents/skills 样本，用量 66,524 tokens 与原生转录逐 token 一致；2) 开放 external 后在工作区与主目录新增 workflows.json、global_workflows、GEMINI.md、AGENTS.md、skills 并存下通过预检，启动上下文准确读出 3 项随机标记，write_file 覆盖 ~/.gemini/GEMINI.md 被拒且原文件未变；3) 后台续聊复用同一 resumeId 并准确复述回执码 8429（仅计增量 11,401 tokens），删除临时对话 .db 后自动回退新会话并携带完整交接输出 PLUM-1531；4) 真实 Rex 1.0.1 窗格刷新就绪后首次提交、执行 run_command、交报关窗，无 .agents/hooks.json 残留，用量 20,516 tokens 与原生转录一致；5) 真实 agy -p 追踪确认主会话 SessionStart 注入 1 条、后续 PreInvocation 去重为 0，invoke_subagent 创建的独立子对话均跳过注入（0），主会话 PreToolUse 改写 knit 命令生效。已将验收小节、索引和脱敏记录更新至 docs/VALIDATION.md、docs/AGENT-INTEGRATION.md 与任务目录 evidence.md，并确认所有临时目录、主目录样本、Worktree 与临时对话清理无残留。未执行全局 pack:install，未在真实服务端触发 30 秒重试提醒、窗格上限终止与数据库内容损坏变体（均已有自动化测试覆盖）。
