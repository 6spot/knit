---
id: k-75ecab922fdb
title: 修复 Antigravity 1.5.22 执行者隔离与工具门禁
status: delivered
stage: null
verification: independent
parent: k-2a89818c91ec
dependsOn: []
priority: P1
createdAt: 2026-12-03T13:02:14.660Z
---

## 目标与范围

Antigravity CLI（`agy`）从 1.5.13 升级至 1.5.22 后引入了三处影响受限执行者隔离与工具门禁的变化，需要补齐适配：

1. **屏蔽用户全局 `~/.agents/skills`**：AGY 1.5.16 新增跨工具全局 skills 发现目录 `~/.agents/skills`。当前外层沙箱的外部输入列表只覆盖 `~/.gemini/config/*`、`~/.gemini/antigravity-cli/skills` 和 `~/.gemini/skills`，未覆盖 `~/.agents/skills`。需将 `~/.agents/skills` 纳入用户级外部定制文本源：
   - 环节未声明 `external` 能力时，外层 macOS `sandbox-exec` 规则拒绝读取与写入 `~/.agents/skills`（含其符号链接指向的真实目标）；
   - 环节声明 `external` 能力（或 `tools: all` / 省略 `tools`）时，保持原有策略允许读取该目录中的文本技能，同时仍禁止写入。
2. **门禁放行纯界面进度工具 `update_steps`**：AGY 1.5.16 新增内置工具 `update_steps`，模型在多步任务中会主动调用它更新界面 checklist，不涉及文件系统、命令或网络副作用。需将其加入 Antigravity `PreToolUse` 门禁的本地无副作用工具白名单并放行，避免被默认拒绝后因 `Knit：` 前缀触发整次执行的权限阻塞误判。
3. **门禁拦截 `run_command` 的 `IsDaemon` 参数**：AGY 的 `run_command` 现以 `IsDaemon: true` 标记常驻后台守护任务（不随 turn 结束终止）。`PreToolUse` 门禁在保留原有 `RunPersistent` 和 `RequestedTerminalID` 拦截的同时，一并拒绝 `IsDaemon` 为真值的调用，要求执行者使用由 Knit 管理生命周期的普通命令。

涉及模块：`src/adapters/antigravity/`（`isolation.ts`、`broker.ts`）、`test/antigravity.test.mjs`，以及如涉及隔离规则说明同步更新 `docs/design/DESIGN.md`。

范围外：
- 不处理后台续聊 `startupFailure` 回退逻辑（见独立子任务）。
- 不处理 `~/.gemini/config/sidecars/`（官方文档标明仅 Antigravity App 启用，CLI 未加载）。
- 不修改主会话插件钩子与插件模板。

## 完成条件

### Requirement: 按环节能力控制全局技能目录访问

#### Scenario: 受限执行者访问用户技能

- GIVEN 环节未声明 `external` 能力，测试主目录有 `~/.agents/skills`，覆盖普通目录及指向另一目录的符号链接两种情况
- WHEN 执行者在沙箱内读取或写入该目录中的测试文件，或通过链接的真实目标访问同一文件
- THEN 读取和写入都被拒绝

#### Scenario: 授权执行者读取技能文本

- GIVEN 环节声明 `external`、使用 `tools: all` 或省略 `tools`，测试主目录只有上述技能文本定制
- WHEN 执行启动源预检，并在沙箱内读取和写入技能文件
- THEN `checkExternal` 通过，执行者可读取文件，写入被拒绝，符号链接的真实目标同样受保护

### Requirement: 按调用内容判定内置工具权限

#### Scenario: 更新界面进度

- WHEN 执行者调用 `update_steps` 更新清单
- THEN `PreToolUse` 返回 `{"decision":"allow"}`，执行可继续

#### Scenario: 拒绝常驻命令

- WHEN 执行者在 `run_command` 中请求 `IsDaemon: true`
- THEN `PreToolUse` 拒绝该调用，给出拒绝常驻命令的原因

#### Scenario: 保留现有命令权限判定

- WHEN 执行者调用 `run_command`，`IsDaemon` 缺省或为 `false`
- THEN 门禁按已有命令权限判定，具备相应权限的普通命令可执行，`RunPersistent` 和 `RequestedTerminalID` 仍受原有限制

验证要求：
- `test/antigravity.test.mjs` 新增覆盖上述三项行为的自动化测试（含沙箱读写验证与门禁单元测试）。
- `npm run typecheck`、`npm run build`、全量 `npm test` 通过（涉及受保护路径与隔离核心链路，须跑全量测试并由独立审查者复核）。

## 待澄清

无。

## 相关资料

- `src/adapters/antigravity/isolation.ts` — 核对 `HOME_EXTERNAL`、`TEXT_SOURCES`、`sandboxProfile` 与 `checkExternal` 的分类及沙箱规则生成方式。
- `src/adapters/antigravity/broker.ts` — 核对 `LOCAL_TOOLS` 白名单与 `run_command` 参数门禁检查。
- `src/adapters/antigravity/protocol.ts` — 核对 `permissionError` 如何依据 `Knit：` 前缀判定权限阻塞。
- `test/antigravity.test.mjs` — 核对现有外层沙箱外部定制文本屏蔽与 `PreToolUse` 门禁测试用例。
- `docs/design/DESIGN.md` — 核对第 7 节中 Antigravity 执行者隔离边界和 `run_command` 限制的现行描述。

## 结果

5 个验收场景均经独立审查通过。Antigravity 1.5.22 执行者按 external 能力限制 ~/.agents/skills 及其符号链接目标的读写，允许 update_steps，拒绝 IsDaemon 常驻命令并保留原命令权限判定。类型检查、构建通过，真实 macOS 沙箱参与的专项测试 82/82 通过，全量 npm test 719 项中 709 通过、10 跳过、0 失败。独立审查复跑了门禁和规则测试，并因嵌套沙箱限制核验实现阶段的原始全量与专项输出，结论 pass（r-c4f65c2b4adc）。
