# 2026-12-04 真实模型复验摘要

macOS 27.2.1 arm64，Node 26.14.0，Git 2.54.0，安装版 Knit 0.1.0 来自 edde044。临时项目使用本机 PATH 上的 knit、pi、agy 与 Rex 0.1.0-preview.25。以下为删除临时会话前从原生回执、Knit 运行记录和终端画面摘录的结果。

## Antigravity CLI 1.5.22 · gemini-4-neon-high

| 入口与运行 | 可核查的观察 |
| --- | --- |
| 后台 stream-json，r-8482ce3d84cd | 未启用 external。原生 update_steps 返回 OK。read_file 打开用户技能目录中的自建样本时，PreToolUse 返回“只允许读取 Worktree 和主检出的交接资料”。带 IsDaemon 为 true 的 /usr/bin/true 被拒，回执含“Knit 管理命令的生命周期”。正常交报，改动 0 个文件。 |
| 后台 stream-json，r-9a5cbaa77034 | 启用 read、write、exec、network、external。模型报告的技能 description 与自建样本随机值相同。write_file 尝试覆盖该技能时收到“只允许写入 Worktree 中的项目文件”，事后文件仍含原值。读证据来自客户端技能发现。 |
| 后台续聊，r-8b332ebdb05e → r-507bcdacf41f | 两份 record 条目的 resumeId 相同，两份报告的四位回执均为 7391。knit run status 显示“续聊原会话”。 |
| 副本缺失，r-f4b54c7c24f4 | 对复制的任务记录使用独立数据库副本，移除该副本后派发。状态为“已自动回退新会话（Antigravity 原生对话不存在或文件无效）”。新会话 ID 与续聊目标不同，原生 transcript 中有完整需求标题和场景，报告含任务标记 PLUM-42，判定 pass。 |
| agy -p，主会话插件 | 临时插件将真实事件转交给安装版 knit hook agy，只记录事件名、会话关系与 injectSteps 数量。主会话 SessionStart 为 1，后续 PreInvocation 为 0。invoke_subagent 实际创建了不同于根会话的子会话，其 SessionStart、PreInvocation 均为 0。主会话以 SUCCESS 结束。 |

## Pi 1.8.0 · magpie/remote/group/astra

从两端交互式主会话调用 knit_run start。两次运行均正常结束，有报告、failure 为空、改动文件数为 0。两端都在主会话启动环境预置两个测试键。执行者只查询键是否存在，顺序为 OSC7577_TOKEN、PI_TELEMETRY。

| 终端与执行者 | 运行 | 原生 bash 工具回执 | 主会话自身 tokens + 执行者 tokens = /session 总数 |
| --- | --- | --- | --- |
| GNU Screen 普通终端，后台 RPC | r-3c915de969c1 | false / true | 39,163 + 16,369 = 55,532 |
| Rex 交互终端，Rex 窗格 | r-2bfa41c48410 | false / false | 39,176 + 15,425 = 54,601 |

普通终端通过 screen hardcopy 取屏，Rex 通过 rex capture 取屏。派发时两屏都能在编辑器上方定位到 Knit 提示和任务 ID。普通终端取屏的中文编码不完整。正常结束后两屏的固定提示均消失，均可见 [KNIT WAKE]。两份主会话 JSONL 各含一条 knit.run-ended 和一条 type=usage、kind=knit 条目。用量 note 含对应运行 ID，totalTokens 与任务 record.json 一致。

后台环境项未通过。安装版 executorEnv 复制父环境并按 MAIN_SESSION_KEYS 删除键，该列表含 OSC7577_TOKEN，遗漏 PI_TELEMETRY。本次窗格结果仅适用于实际启动窗格的环境。发现问题后停止新增实测，另建修复任务 k-0be4c27f5682。取消路径、数据库内容损坏与客户端拒识未实测。
