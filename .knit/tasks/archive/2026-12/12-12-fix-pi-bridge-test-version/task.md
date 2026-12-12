---
id: k-c149669ff72f
title: 修复 Pi 升级后桥接测试被跳过的问题
status: delivered
stage: null
workflow: bugfix
verification: independent
parent: null
dependsOn: []
priority: P1
createdAt: 2026-12-12T02:02:34.472Z
---

## 目标与范围

Pi 升级到 `1.10.0` 后，通知卡片、工具批次与 `steer` 顺序、Responses 请求重放这三项离线测试仍只认 `1.7.0`，测试命令成功退出也看不出新版本是否兼容。已于 2026-12-12 离线实测核对：

- 本机 `pi --version` 为 `1.10.0`，当前运行 `test/bridge.test.mjs` 确实时跳过这 3 项；
- 解开版本硬编码后，工具批次与 Responses 重放 2 项在 Pi `1.10.0` 下直接通过，通知卡片 1 项精准暴露两处因长期跳过导致的漂移：`piNoticeLines` 活动任务夹具缺少 `draft: null`（触发 `draftNextAction` 读取 `undefined.reasons` 报错），以及 `docs/design/DESIGN.md#9.1` 通知示例缺少由 `test/fixtures/pi-notice/report.md` 的 `## Attention` 生成的「留意」行；
- 补齐上述两处后，3 项离线测试在 Pi `1.10.0` 下 3/3 全部通过，Pi `1.10.0` 内部导出接口无不兼容。

因为本任务能立即恢复 Pi 桥接回归护栏且被后续停滞提醒任务前置依赖，优先级提至 `P1`，可最先实施。

- 按当前 `PATH` 上的 `pi` 定位安装包，核对 CLI 与包版本一致。测试名称、查找路径、跳过提示和版本断言都去掉对固定版本的依赖。保留现有受管安装和直接从启动入口解析包的方式。
- 修正通知卡片用例的任务数据，活动任务提供 `draft: null`。让设计文档中的通知示例与报告夹具生成的正文一致，包含「留意」行。保留完整正文比较、窄屏渲染和模型收到的消息内容校验。
- 仅调整测试及对应文档示例。保持 Pi 桥接运行逻辑、依赖版本与通知行为不变。AGY 续聊、停滞提醒和用量统计均在范围外。验证使用本地安装包和离线数据，无需调用真实模型或全局安装。

## 完成条件

### Requirement: 跟随当前 Pi 安装执行三项离线兼容性测试

#### Scenario: 受管安装实际执行三项断言
- GIVEN 当前 `PATH` 上的 `pi --version` 为 `1.10.0`
- WHEN 运行 `node --test --test-reporter=spec test/bridge.test.mjs test/bridge-run.test.mjs`
- THEN 能指出修复前三项被跳过的原因，修复后三项实际执行并通过，通知标题只出现一次，窄屏渲染、送给模型的消息、与设计示例的完整正文比较以及工具批次顺序和重放断言继续生效。

#### Scenario: 切换版本或直接使用包入口
- WHEN 在隔离的 `PATH` 中切换到另一版本的 Pi，或通过包内启动入口定位安装包
- THEN 版本号变化本身不触发跳过，测试使用当前入口对应的包。若出现真实接口不兼容，报告具体原因。能访问本机保留的 `1.9.1` 时可直接用其 `node_modules/.bin` 临时置于 `PATH` 开头，不切换全局版本。

#### Scenario: 未安装 Pi 时带原因跳过
- WHEN `PATH` 中找不到 `pi` 可执行文件
- THEN 三项测试均跳过并明确说明原因。

#### Scenario: 安装故障可见
- WHEN 能找到 `pi`，但查询版本失败、定位不到对应包、包版本与 CLI 冲突或内部接口不兼容
- THEN 测试失败并指出原因，不能把安装故障或接口变化记作跳过。

按仓库分级验证，交回测试与文档改动，列出实际验证的 Pi 版本、三项用例的执行结果和未验证项。模拟版本切换的结果与实际安装版本的结果分开说明。

## 待澄清

## 相关资料

- `test/bridge.test.mjs` 核对 `installedPiPackage()` 和三项使用本机 Pi 的离线用例。
- `test/fixtures/pi-notice/report.md` 核对通知中的验证依据、限制和待核对事项。
- `test/bridge-run.test.mjs` 对照同一份报告生成的「留意」行及其顺序。
- `docs/design/DESIGN.md#9.1 Pi 通知标题` 核对卡片测试直接引用的完整示例。

## 结果

修复 Pi 升级造成三项桥接测试被跳过的问题。仅改测试与 DESIGN 示例，跟随 PATH 上的 Pi 校核 CLI 和包版本，补齐活动任务 draft 及通知留意行。4 个场景独立审查通过。真实受管 Pi 1.10.0 桥接 47/47，无跳过，真实 Pi 1.9.1 包入口三项 3/3。隔离 PATH 缺 Pi 时三项带原因跳过，版本查询、包定位、版本冲突与接口故障会明确失败。typecheck、lint、build、架构 3/3、diff 检查通过。审查中曾遇到 dist/cli/knit.js 暂缺，构建完成后桥接复测 47/47。默认并发 npm test 共 791 项，782 通过、2 失败、7 跳过，Rex 关窗用例在读取 layers 时未取得文件，父子测试各计一次失败，根因未确定。该文件单跑 108/108，并发 4 全量 784 通过、0 失败、7 项因跨文件系统环境跳过。两轮全量三项 Pi 测试均通过。无运行逻辑、配置或依赖改动。
