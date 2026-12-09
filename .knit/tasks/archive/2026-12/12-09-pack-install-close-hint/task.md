---
id: k-244ae0db6f60
title: 全局安装新版 Knit（含无审查收尾提示修复）
status: delivered
stage: null
workflow: feature
verification: self
parent: null
dependsOn: []
priority: P2
createdAt: 2026-12-09T06:51:35.538Z
---

## 目标与范围

已获用户明确授权（2026-12-09 用户指令「交付并安装」），在基线提交 `1c5154f` 上完成发版前双环境全量验收并执行 `npm run pack:install` 更新本机全局 `knit`。

## 完成条件

- Rex 终端与普通终端（剥离 `REX_*` / `TERM_PROGRAM`）各跑一次全量 `npm test` 均 0 失败通过。
- `npm run pack:check` 与 `npm run pack:install` 均退出码 `0`。
- 全局 `PATH` 上的 `knit --version` 输出 `0.1.0` 且 `knit workflow validate --env` 通过。

## 待澄清

无。

## 相关资料

- `scripts/pack-install.mjs` — 查看全局打包与安装脚本行为
- `scripts/pack-check.mjs` — 查看发布白名单与包内容核验项

## 结果

已在基线提交 1c5154f 上完成发版前双环境全量验收与全局安装：Rex 终端与普通终端（剥离 REX_*/TERM_PROGRAM）全量 npm test 各 770 项均 760 通过、10 跳过、0 失败；npm run pack:check 通过（91 个文件）；npm run pack:install 成功更新全局 knit 0.1.0；全局 knit --version=0.1.0 且 knit workflow validate --env 通过。
