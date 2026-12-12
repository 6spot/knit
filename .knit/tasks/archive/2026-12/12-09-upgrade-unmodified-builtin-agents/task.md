---
id: k-818d3ab79231
title: 支持 knit upgrade 自动更新未自定义的内置角色模板
status: delivered
stage: null
workflow: feature
verification: independent
parent: null
dependsOn: []
priority: P2
createdAt: 2026-12-09T06:38:18.996Z
---

## 目标与范围

解决旧版内置角色文件无法随 `knit upgrade` 更新的问题，同时保护项目对角色文件的定制。现有升级逻辑保留了所有已存在的角色文件。

已定方向（方案 B）
- **继续保留项目内拷贝**：`knit init` 照常在项目内生成 `.knit/agents/{implement,review,repro,investigate}.md`，让用户在项目里所见即所得地直接查看与随时自定义，不引入强制包内直读标识（放弃 `knit:agents/` 方案）。
- **内置原件跟着变、用户自定义绝不动**：`knit upgrade` 升级项目时，对 `.knit/agents/*.md` 不再一刀切 `keepOnUpgrade: true` 全部跳过，而是区分文件是否被用户自定义修改过：
  - 与当前安装包模板一致：保持不变（不产生多余备份）；
  - 未被用户自定义修改过的旧版内置模板：先备份至 `.knit/.runtime/backups/<时间>/`，再更新为新版内置模板；
  - 已被用户自定义修改过的文件：严格保留原件不覆盖，并在 `knit upgrade` 输出中将其与“已最新无需改动”的文件区分开，明确提示该文件已保留用户自定义内容且与新版模板存在差异（可选提示如何对照新版模板）。
- **实现细节约束**：
  - 采用包内历史 SHA-256 表，按内置角色路径分别匹配。核对 `assets/templates/agents/` 下四个角色文件的 Git 历史后，按 CRLF 转 LF 去重共 19 个指纹（implement 7、review 10、repro 和 investigate 各 1，含当前版）。仅匹配同一角色的已知原件，无需在项目里新增基线文件或在用户运行时依赖 Git。历史表保留既有条目，配套单测断言当前 4 份模板均在各自表中，防止以后改动漏登记。
  - 保留文件的原始字节，只有指纹比较时将 CRLF 视作 LF。当前版换行不同也不改写。项目文件恰好等于同角色某个旧版的内容时按该旧版处理。未知内容、跨角色拷贝、仅有空白或尾行差异均按自定义保留。尊重项目通过符号链接管理角色的做法，升级不得替换角色链接或通过链接改写其外部目标。
  - 复用已有模板备份和带版本核对的写入路径。升级有误时可从本次备份目录按相对路径取回旧版原件。
- **范围边界**：
  - 本次机制面向 `.knit/agents/{implement,review,repro,investigate}.md` 这类内置角色 `.md` 文件；
  - `.knit/workflow.yaml` 仍保持 `keepOnUpgrade: true`（项目流程配置不自动覆盖）；
  - 宿主插件内置规则文件（如 `.agents/plugins/knit/rules/AGENTS.md`）维持现行 `knit upgrade` 自动更新机制；
  - `knit init`、`knit init --force` 语义保持不变，验证只用隔离项目。同步调整 CLI 输出、README、`docs/design/DESIGN.md` 的相关说明和 `test/init.test.mjs` 的升级测试。交回实现、测试、文档及验证证据，由主会话核对后本地交付。

## 完成条件

### Requirement: knit upgrade 自动更新未自定义的内置角色文件并保护自定义文件
在项目运行 `knit upgrade` 时，能够区分未修改的旧版内置角色模板与用户自定义过的角色文件，分别执行备份更新与保留提示。

#### Scenario: 未修改的旧版内置角色模板在 knit upgrade 时自动更新
- GIVEN 项目中的 `.knit/agents/implement.md` 为旧版 Knit 内置模板且用户未作修改（含仅换行符差异场景）
- WHEN 运行 `knit upgrade`
- THEN 原件先备份至 `.knit/.runtime/backups/<时间>/.knit/agents/implement.md`
- AND `.knit/agents/implement.md` 被更新为当前安装包的新版内置模板
- AND 备份逐字节等于原件，包含原换行符，再次运行 `knit upgrade` 无变更、不产生新备份

#### Scenario: 当前版和缺失文件
- GIVEN 已有的角色内容与当前模板一致或仅有 CRLF 差异，另一角色文件缺失
- WHEN 运行 `knit upgrade`
- THEN 当前版保持原始字节且无需备份或自定义警告，缺失项按当前模板补齐

#### Scenario: 用户自定义过的角色文件在 knit upgrade 时严格保留
- GIVEN 用户修改过项目中的 `.knit/agents/review.md`
- WHEN 运行 `knit upgrade`
- THEN `.knit/agents/review.md` 内容保持原样不被覆盖
- AND 输出中明确标出该文件已保留用户自定义内容（与“已最新无需改动”的保留项可区分，便于用户知悉新版模板存在差异）
- AND 跨角色复制旧模板、仅多一个空格的文件也保留，不产生该文件的备份

#### Scenario: 角色通过符号链接管理
- GIVEN 角色文件为指向旧版模板的符号链接，或角色目录链接到项目外目录
- WHEN 运行 `knit upgrade`
- THEN 不替换链接，不改写外部角色文件

#### Scenario: 模板变动必须登记
- WHEN 运行角色模板指纹测试
- THEN 四份当前内置模板的指纹都能在各自历史表中找到，漏登记时测试能指出对应的文件

#### Scenario: workflow.yaml 与其他既有升级行为不受影响
- WHEN 项目同时定制了 `.knit/workflow.yaml` 与宿主钩子配置并运行 `knit upgrade`
- THEN `.knit/workflow.yaml` 仍保持原样，宿主钩子与 `.knit/config.json` 照常合并更新

### 验证命令
- `npm run typecheck` 通过
- `npm run lint` 通过
- `npm run build` 通过
- `node --test test/architecture.test.mjs test/init.test.mjs` 与受影响测试全部通过。涉及包内模板升级，补跑全量 `npm test` 与 `npm run pack:check`，分别列出结果与跳过原因。用实际历史模板在临时项目验旧版更新、备份及重复升级，新安装包识别不依赖目标项目的 Git 历史。

## 待澄清

## 相关资料

- `src/application/init.ts` — 查看 `CORE_TEMPLATES`、`keepOnUpgrade` 与 `applyTemplates` 模板备份写入逻辑
- `src/application/upgrade.ts` — 查看 `upgradeProject` 与 `upgradeTemplate` 现有合并/跳过机制
- `src/cli/project.ts` — 查看 `knit upgrade` 的 `已保留` 分区输出文案
- `assets/templates/agents/` — 查看当前 4 份内置角色模板文件
- `test/init.test.mjs` — 查看现有 `knit init` 与 `knit upgrade` 升级测试用例
- `docs/design/DESIGN.md` — 同步更新 `knit upgrade` 对内置角色模板的处理说明

## 结果

knit upgrade 现按同角色历史 SHA-256 识别四份内置角色，只归一 CRLF。旧版先逐字节备份再更新，当前版保留，缺失补齐，定制或未知内容单列提示，链接跳过。保留工作流、宿主合并及 init 语义，更新 README、DESIGN 与 CLI。主会话独立对照 Git 历史核实随包表的 7+10+1+1 个指纹全部一致。6 个场景独立审查通过。实现环境 typecheck、lint、build、架构与初始化 31/31、pack:check 41 项、git diff --check 均通过，全量 796 项，789 通过、0 失败、7 项因未设置 KNIT_TEST_CROSS_DEVICE_DIR 跳过。审查环境定向 29/31，全量 678 通过、111 失败、7 跳过，报告确认其中 108 个用例受嵌套 sandbox-exec、ps 或插件目录访问限制，另计 3 个父套件。审查使用临时 npm 缓存打包检查通过。未全局安装，未对主检出运行升级。
