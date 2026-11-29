---
id: k-d0246494491e
title: 缩短 Pi 未选任务时读取上下文的启动耗时
status: delivered
stage: null
verification: self
parent: null
dependsOn: []
priority: P1
createdAt: 2026-11-29T12:36:39.046Z
---

## 目标与范围

缩短 Pi 在未选任务时重复读取上下文的等待耗时。Pi 在每轮 `before_agent_start` 和带工具结果的 `turn_end` 都会通过 `readBlocks` 重新启动 `knit context --json` 子进程（本机实测中位数约 62 毫秒，其中 Node 冷启动与 `yaml`/`commander`/`pi-schema` 加载占绝大多数；仅延迟加载派发模块只能省约 6.5 毫秒）。

改为在 Pi 桥接扩展模板 `assets/templates/pi/extensions/knit.ts` 中，为未选任务路径增加会话实例内的轻量内存缓存：

- 读取前计算项目 `.knit` 目录与 `.knit/standards/` 下所有 `.md` 文件（含子目录）的相对路径及 `stat` 指纹（包含 `dev`、`ino`、`size`、`mtimeNs`、`ctimeNs`；目录缺失或变化同样体现在指纹中）。
- 未选任务且指纹与上次成功缓存一致时，直接复用缓存的分块结果，不再启动 `knit context --json` 子进程。
- `knit context --json` 返回非零退出码或无效分块时**不缓存**错误结果，确保问题修复后下一次读取立即恢复。
- 缓存仅保存在单个 `knitBridge` 实例内，不跨实例共享全局状态；已选任务路径保持原有行为，不走未选任务缓存。
- 仅使用 Node 内置模块和擦除类型后可直接运行的 TypeScript 写法，符合模板约束。

范围外：不拆分 CLI 端的 `session-context.ts` 或添加 YAML 解析快路径（延后，仅在后续需要同步压缩命令型宿主 `PreInvocation` 钩子耗时时另行评估）；不修改仓库中已生成的 `.pi/extensions/knit.ts` 副本。

## 完成条件

### Requirement: Pi 未选任务时按文件指纹复用上下文分块

#### Scenario: 未选任务连续触发上下文读取时跳过重复子进程

- GIVEN 一个使用 Pi 桥接扩展且未选中任务的项目，且 `.knit/standards/` 未发生变化
- WHEN 在同一会话实例中连续触发 `before_agent_start` 和带工具结果的 `turn_end`
- THEN 首次调用 `knit context --json` 获取并缓存分块，后续读取直接命中缓存且不再启动 `knit` 子进程，注入或判重所需的分块内容与未缓存时一致。

#### Scenario: 规范变化、目录异常或错误结果不返回过期缓存

- WHEN 在未选任务状态下编辑已有项目规范或避坑清单、新增或删除 `.knit/standards/`（含子目录）中的 `.md` 文件，或 `.knit/` 目录状态变化，或某次 `knit context --json` 执行失败后恢复正常
- THEN 任何上述变化都会使缓存失效并在下一次读取时重新调用 `knit context --json` 返回最新内容；失败结果不会被缓存，恢复后下一次读取成功返回正常分块。

#### Scenario: 已选任务、模板类型检查与桥接回归测试保持正常

- WHEN 选中任务、读取失效选中 ID 或取消选中，并运行 `npm run typecheck`、`npm run build` 及 `node --test test/bridge.test.mjs test/context.test.mjs`
- THEN 已选任务状态与补充规范、失效 ID 提示及取消选中行为保持不变，模板通过 `tsconfig.templates.json` 检查，相关测试全部通过。

## 待澄清

## 相关资料

- `assets/templates/pi/extensions/knit.ts`（`knitBridge` 与 `readBlocks`）。
- `src/application/project-config.ts`（`loadStandards` 扫描 `.knit/standards/` 的范围约定）。
- `test/bridge.test.mjs`、`test/context.test.mjs`、`tsconfig.templates.json`。

## 结果

Pi 未选任务时，每个桥接实例按 `.knit`、规范目录和各层 `.md` 的相对路径及 stat 指纹复用成功解析的上下文分块。已验证跨钩子复用、实例隔离、规范编辑及增删、目录异常及恢复、CLI 失败或返回无效分块后的重试，以及选中、失效 ID 和取消选中。缺少本地 `.knit` 时也实测了父项目规范的实时读取。

本机 macOS arm64、Node 26.3.0、两份项目规范，同一 CLI 下首次读取加 12 次交替触发 `before_agent_start` 和带工具结果的 `turn_end`，子进程从 13 次减为 1 次，12 次重复读取的中位耗时从 64.321 ms 降到 0.096 ms。编辑避坑清单后的下一次读取另启动 1 次 CLI，并得到新正文。

类型检查、模板类型检查、构建和 `git diff --check` 均通过。主会话修正了测试计数器在 Node 24.0.0 上漏报的问题，该版本 4 个缓存用例通过。最终定向测试通过 41/41；`npm test` 共 685 项，678 通过，0 失败，7 项因未配置第二个文件系统的可写目录而跳过。改动保存在任务工作树。
