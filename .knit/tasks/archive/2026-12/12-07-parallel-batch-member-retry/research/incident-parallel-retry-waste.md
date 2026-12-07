# 运行实证摘录：并行审查单成员失败导致已通过成员反复陪跑

来源：本机 `InvisKey` 项目任务 `12-07-m1-rime-decoder-blackbox` 的实际执行时间线（`record.json`）。

| 序号 | Run ID | 环节 | 执行器 | 批次 | 结论 / 失败原因 |
| --- | --- | --- | --- | --- | --- |
| 4 | `r-3377b6298bdf` | `implement` | — | — | 正常结束（返工修复后） |
| 5 | `r-60e5117ae8b9` | `review` | `pi-review` | `b-8293d84eabc9` | `pass` |
| 6 | `r-0a509360041f` | `review` | `agy-review` | `b-8293d84eabc9` | 失败：Antigravity 启动后 30 秒内未收到客户端事件 |
| 7 | `r-4a7bc5d643dd` | `review` | `pi-review` | `b-5ac4e622d97a` | `pass`（因整批重跑被迫重审） |
| 8 | `r-36a6852358f9` | `review` | `agy-review` | `b-5ac4e622d97a` | 失败：Antigravity 启动后 30 秒内未收到客户端事件 |
| 9 | `r-031a4cf979f8` | `review` | `pi-review` | `b-5c1a957fca20` | 失败：执行者被中止（被迫重审第 3 次） |
| 10 | `r-2e03e8448c99` | `review` | `agy-review` | `b-5c1a957fca20` | 失败：Antigravity 权限阻塞 |
| 11 | `r-99ba8bfa6347` | `review` | `pi-review` | `b-62de54ee5deb` | `pass`（被迫重审第 4 次） |
| 12 | `r-896986211b6a` | `review` | `agy-review` | `b-62de54ee5deb` | `pass` |

另外在 `12-07-m1-macos-imk-shell` R3 → R4 中，`agy-review`（`r-d96af3b8372f`）已经 `pass`，仅 `pi-review`（`r-4b774ee2b01f`）因模型 0 工具调用直接输出 `blocked` 失败，重派 R4 时主会话也无法只重跑 `pi-review`，被迫同时派发两位并在 `--instruction` 中让 `agy-review` 写“沿用已核验部分”以凑齐双人 `pass`。
