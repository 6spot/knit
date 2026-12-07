# 运行实证摘录：同环节重派并行审查时的跨执行者报告泄漏

来源：本机 `InvisKey` 项目中，并行 `review` 批次因单个成员失败或 `blocked` 交回主会话后、未经 `implement` 直接重派 `review` 的真实交接文件。

## 实证 1：全新会话重派（`12-07-m1-rime-decoder-blackbox` R2 → R3）

R2 批次 `b-8293d84eabc9`：`pi-review`（`r-60e5117ae8b9`）`pass`，`agy-review`（`r-0a509360041f`）30 秒启动超时失败。
主会话加 `--fresh` 重派 R3 批次 `b-5ac4e622d97a`（`r-4a7bc5d643dd`、`r-36a6852358f9`）时，两人的 `message.md` 中均出现了：

```xml
<previous-report stage="review" path=".../.knit/.runtime/runs/r-60e5117ae8b9/report.md" executor="pi-review" verdict="pass">
...（完整内联了 pi-review 上一轮 pass 的审查报告正文）...
</previous-report>

<previous-report stage="review" path=".../.knit/.runtime/runs/r-0a509360041f/report.md" executor="agy-review" verdict="null">
...
</previous-report>
```

结果：本应独立盲审的 `agy-review`（`r-36a6852358f9`）直接收到了同阶段另一位审查者 `pi-review` 已经通过的完整报告。

## 实证 2：续聊重派（`12-07-m1-macos-imk-shell` R3 → R4）

R3 批次 `b-792f17cbe35e`：`pi-review`（`r-4b774ee2b01f`）`blocked`，`agy-review`（`r-d96af3b8372f`）`pass`。
主会话直接重派 R4 批次 `b-e49b6aa2ba85`（`r-fe11be246ad9`、`r-0bce8b767f7a`）时，两人的 `resume-message.md` 中均包含：

```text
pi-review（blocked）的报告：.../.knit/.runtime/runs/r-4b774ee2b01f/report.md

agy-review（pass）的报告：.../.knit/.runtime/runs/r-d96af3b8372f/report.md
```

## 对照设计与源码

- `docs/design/DESIGN.md` 第 7.1 节：「使用全新会话再次进入一个环节时，执行者收到上一批各成员的报告，以及自己上一次进入该环节的报告。并行复审时，每位审查者收到实现者的新报告和自己上一轮的审查报告。」
- `src/application/run-prepare.ts` 当前实现：`const previous = batches.at(-1) ?? []`，直接取最近一次已完成批次（无论是否同环节）作为全批共享的 `reports`，导致同环节直接重派时把同批所有审查成员的报告一起当作 `previous-report`（新会话）和 `reports`（续聊）发给了每位成员；反而遗漏了最近一次上游环节（如 `implement`）的报告。
