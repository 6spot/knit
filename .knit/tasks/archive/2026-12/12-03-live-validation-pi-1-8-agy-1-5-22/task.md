---
id: k-e1930aa96532
title: Pi 1.8.0 与 Antigravity 1.5.22 真实模型复验
status: delivered
stage: null
verification: self
parent: k-2a89818c91ec
dependsOn:
  - k-322c497ff191
priority: P2
createdAt: 2026-12-03T13:02:51.708Z
---

## 目标与范围

使用全局重装后的最新 `knit`（依赖前置子任务 `k-322c497ff191`），在独立临时 Git 项目中用本机真实 **Pi 1.8.0**、**Antigravity CLI 1.5.22** 与真实模型完成升级后的关键路径复验，并将可复现的验收结论更新到 `docs/VALIDATION.md` 与 `docs/AGENT-INTEGRATION.md`。

用户已单独授权本项实机复验并确认沿用工作流的两个模型。Pi 使用 `magpie/remote/group/astra`，Antigravity 使用 `gemini-4-neon-high`，本项真实调用计入本机账号用量。全局安装来自 `edde044`，已在前置任务中验收。本项在新开的临时项目和宿主会话中验证。

重点实测场景（在临时项目目录进行，不污染主仓库工作区）：
1. **Antigravity 1.5.22 执行者**：
   - 受限能力（不含 `external`）下验证无法读取 `~/.agents/skills`，放开 `external` 后可读不可写；
   - 触发或验证 `update_steps` 被门禁放行、`run_command` 的 `IsDaemon: true` 被门禁拒绝；
   - 后台 `stream-json` 续聊原会话正常续跑，以及删除/破坏 `.db` 或模拟 AGY 拒识后能自动回退完整交接新会话；
   - 核对主会话插件在原生子 Agent 中跳过讨论规范注入、主会话本身正常注入与去重。
2. **Pi 1.8.0 执行者与主会话桥接**：
   - Pi 1.8.0 执行者（后台 RPC 与可选 Rex 窗格）正常派发、交报、结算；验证执行者环境中无 `OSC7577_TOKEN` 与 `PI_TELEMETRY`；
   - Pi 1.8.0 交互式主会话（覆盖 Rex 与非 Rex 终端）派发任务后，目视核对输入框上方固定提示（`setWidget`）可见且在结束/取消后清除；
   - Pi 1.8.0 主会话派发并等待唤醒后，核对 `[KNIT WAKE]` 通知卡及 `pi.appendUsage()` 写入主会话会话记录与统计。
3. **文档留证**：
   - 将本次验收的日期、环境版本（macOS、Node、Pi 1.8.0、Antigravity CLI 1.5.22、实际模型与入口）、观察结果、实验范围与未覆盖项记入 `docs/VALIDATION.md`，并按需更新 `docs/AGENT-INTEGRATION.md` 的验收索引。
   - 实测证据摘要（不含密钥或隐私信息）保存在本任务目录下。

范围外：
- 不在此任务中修复源码缺陷；若实测暴露新问题，停止验收并记录根因与证据，另建修复任务。

## 完成条件

- 已取得用户明确授权调用真实模型，且所有临时验收目录在完成后已清理干净。
- 上述 Pi 1.8.0 与 Antigravity 1.5.22 关键场景均已逐项实测并留存可核查记录（未覆盖或受限项显式标注，不做未核实结论）。
- `docs/VALIDATION.md` 已新增本次升级验收小节，`docs/AGENT-INTEGRATION.md` 已有接入记录索引保持准确。
- 仅改动文档与任务留证文件；确认无源码改动且文档链接有效。

## 待澄清

无。

## 相关资料

- `docs/VALIDATION.md` — 核对既有验收小节的写法与信息项（版本、平台、模型、入口、观察结果、边界）。
- `docs/AGENT-INTEGRATION.md` — 核对第 4 节验收场景清单与“已有接入的验收记录”索引。
- `AGENTS.md` — 核对调用真实模型单独授权与文档写法要求。
- `.knit/workflow.yaml` — 核对本仓库当前配置的 Pi 与 Antigravity 模型及环节定义。

## 结果

2026-12-04 使用 edde044 构建的全局 Knit 0.1.0、Pi 1.8.0（magpie/remote/group/astra）与 Antigravity CLI 1.5.22（gemini-4-neon-high）完成本次实机验收记录。执行者实测环境为 macOS 27.2.1 arm64、Node 26.14.0、Rex 0.1.0-preview.25。验收发现一项失败，按任务约定停测。

Pi 后台 RPC 运行 r-3c915de969c1 的原生工具回执显示：主会话预置 OSC7577_TOKEN 和 PI_TELEMETRY 后，执行者查询两个键是否存在，依次为 false 和 true。Rex 窗格运行 r-2bfa41c48410 这次依次为 false 和 false。Knit 已移除主动设置的 PI_TELEMETRY=0，但共享环境清理列表仅列入 OSC7577_TOKEN，后台复制父环境时会保留已有的 PI_TELEMETRY。现象已登记为「Pi 后台执行者继承宿主的 PI_TELEMETRY」（k-0be4c27f5682）修复草稿。

Pi 在普通终端（GNU Screen）和 Rex 的派发、正常结束后输入框上方提示清除、各一次 [KNIT WAKE] 和用量入账均有原始记录。每端一条 kind=knit 记录，分别为 16,369 与 15,425 token，主会话 /session 总数分别为 55,532 与 54,601。普通终端取屏的中文编码不完整，可辨识提示位置、任务 ID 和唤醒标记。

Antigravity 的技能读写限制、update_steps 放行与守护命令拒绝、正常续聊及会话副本缺失时回退、主会话注入去重和原生子 Agent 跳过注入均有实测证据。取消后的 Pi 提示清除、数据库内容损坏和客户端拒识这两个回退变体未单独实测。临时项目、样本、会话及终端已清理。

docs/VALIDATION.md 与 docs/AGENT-INTEGRATION.md 的验收小节及索引已更新，链接、锚点和 git diff --check 通过。脱敏证据保存在任务目录 evidence.md，验收工作树与待归档副本的 SHA-256 均为 488493ef990ce458198d81d195f707f85e2bc6e0af08a60f3b82b679af4cf429。源码无改动。
