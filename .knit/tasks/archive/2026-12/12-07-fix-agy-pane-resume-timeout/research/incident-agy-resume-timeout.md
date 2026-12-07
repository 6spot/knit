# 运行实证摘录：Antigravity 窗格续聊 4/4 超时回退

来源：本机 `InvisKey` 项目中启用了 `review.resume: true` 的 4 次 `agy-review` 窗格续聊尝试（均为 Rex 窗格模式，`pane.json` 存在，非后台 `agy.jsonl`）。

## 4 次超时记录汇总

| 执行 ID | 任务 | 请求恢复的原生对话 ID | 原生 `.db` 文件 | `worker.log` 记录 | 原生 `transcript_full.jsonl` 现状 |
| --- | --- | --- | --- | --- | --- |
| `r-c522d945da22` | `12-07-m1-ffi-c-abi` | `1daf2ca2-3042-45f3-91c7-c843957b031f` | 存在 | `正在恢复原会话` → `已自动回退新会话（等待 Antigravity 确认恢复的原生对话超时）` | 存在第 2 条 `USER_INPUT`（row 33），末条状态 `CANCELED` |
| `r-e3ba8dea3f26` | `12-07-m1-macos-imk-shell` | `94a0ccc3-3e33-459f-af83-d701a16e2f9e` | 存在 | 同上 | 存在第 2 条 `USER_INPUT`（row 59），已进入模型推理步骤 |
| `r-0bce8b767f7a` | `12-07-m1-macos-imk-shell` | `5e86ccb9-df17-4656-b4fb-3783290865df` | 存在 | 同上 | 存在第 2 条 `USER_INPUT`（row 46），已有 `PLANNER_RESPONSE`，末条 `CANCELED` |
| `r-0a509360041f` | `12-07-m1-rime-decoder-blackbox` | `de263544-24a2-420a-9230-6fc3fcb98110` | 存在 | 同上；回退新会话后再次触发 `30 秒内未收到客户端事件` 失败 | 存在第 2 条 `USER_INPUT`（row 66），已有 `PLANNER_RESPONSE`，末条 `CANCELED` |

## 根因对应代码位置

1. `src/adapters/antigravity/execution.ts` 的 `start()` 生成 `agy-hooks.json` 时仅注册了 `SessionStart`、`Stop`、`PreToolUse`，未注册 `PreInvocation`（对比主会话插件 `src/adapters/antigravity/host-hook.ts` 同时处理 `SessionStart` 与 `PreInvocation`）。
2. `agy` 在 `--conversation <id> --prompt-interactive <message>` 恢复已有对话并立即提交第 2 轮输入时，不会触发 `SessionStart`（`src/application/run-usage.ts` 中已有「缺失 SessionStart 的续聊」注释佐证），而是触发 `PreInvocation` 后直接进入模型思考。
3. 因未收到 `SessionStart`，在模型完成思考并发起首个 `PreToolUse` 或结束触发 `Stop` 之前，`observeConversation()` 不会被调用；当模型首轮思考超过 30 秒（如 `gemini-4-neon-high` + `thinking: high`），`startupTimer` 届满触发 `startupError("等待 Antigravity 确认恢复的原生对话超时")`，将实际已成功恢复并正在执行的会话中止并回退为新会话。
4. 同时，`hook()` 当前只在 `event === "SessionStart"` 时初始化续聊的 `transcriptCursor`（定位至续聊前的 `statSync(file).size`）并调用 `rememberUsageStart()`；补充 `PreInvocation` 后需一并保证首轮续聊的游标和用量起点正确定位。
