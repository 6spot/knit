# 运行实证摘录：Antigravity 后台流报告滞后导致权限阻塞误判

来源：本机 `InvisKey` 项目任务 `12-07-m1-rime-decoder-blackbox` 的第 4 批并行审查 `b-5c1a957fca20` 中 `agy-review` 执行记录 `r-2e03e8448c99`（`session/agy.jsonl`，共 613 行）。

## 关键事件时间线

1. **L31（`step_index: 16`）**：执行者调用 `read_file` 读取系统头文件 `/opt/homebrew/opt/librime/include/rime_api.h`，被 Knit `PreToolUse` 钩子拒绝并记入 `backgroundErrors`：
   ```json
   {"event":"step_update","step_update":{"step_index":16,"state":"ERROR","step_type":"tool","tool_name":"read_file","tool_info":{"name":"read_file","parameters":{"Path":"/opt/homebrew/opt/librime/include/rime_api.h"},"error":{"type":"TOOL_ERROR","message":"tool call denied by pre-tool hook: Knit：read_file 只允许读取 Worktree 和主检出的交接资料"}}}}
   ```
2. **L38（`step_index: 20`）及后续步骤**：执行者改用 `run_command`（`sed`/`grep`）读取同一头文件并完成全套隔离编译与测试。
3. **L589–L611（`step_index: 37`）**：最终 `agent_response` 通过 `text_delta` 完整输出了规范格式的审查报告，首行含 `KNIT_AGY_SUBMIT`，末尾含合法 JSON 块，并在 L611 标记 `state: "DONE"`：
   - 首部（前 160 字符）：
     `KNIT_AGY_SUBMIT\n# 独立复审报告（只读审查）\n\n**结论：通过（\`pass\`）。** 首轮阻塞项已修复，所有完成条件均已亲自核验通过，未发现新增阻塞缺陷。...`
   - 尾部：
     ````markdown
     ```json
     {
       "verdict": "pass",
       "changedPaths": []
     }
     ```
     ````
4. **L612（`event: "result"`）**：`agy` 发出 `status: "SUCCESS"`、`num_turns: 1`、`error: null`、`denied_actions: null`，但 `result.response` 字段**不是 `step 37` 的文本**，而是早期步骤的进度说明：
   ```text
   I have started the `inviskey-rime` debug, release, and workspace test runs using an isolated `CARGO_TARGET_DIR` and am waiting for them to finish.
   ```
5. **Knit 结算结果**：
   - `src/adapters/antigravity/execution.ts` 的 `background()` 未缓存 `step_update` 中 `step_type === "agent_response"` 的文本，仅将 `result.response` 传入 `resultOf()`。
   - 因 `result.response` 首行不是 `KNIT_AGY_SUBMIT`，而 `this.backgroundErrors` 中仍保留 L31 的 hook 拒绝错误，`src/adapters/antigravity/protocol.ts` 的 `resultOf()` 命中 `errors.some(permissionError)`，将整次已提交 `pass` 报告的执行错判为：
     `Antigravity 权限阻塞：tool call denied by pre-tool hook: Knit：read_file 只允许读取 Worktree 和主检出的交接资料`
