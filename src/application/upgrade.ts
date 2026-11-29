import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { HostOptions, SharedSettings } from "../contracts/host.js";
import { readWithVersion } from "../infrastructure/fs.js";
import { isLauncherHook, projectTemplates, readTemplate, writeTemplates, type ProjectTemplate, type TemplateWrite } from "./init.js";
import { CONFIG_PATH, isJsonObject, mergeConfig, parseJson, readWorkflow } from "./project-config.js";

export function upgradeProject(root: string, hosts: HostOptions = {}) {
  if (!statSync(join(root, ".knit"), { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error("这个项目里没有 .knit/ 目录，请先运行 knit init");
  }
  const kept: string[] = [];
  const writes = projectTemplates(root, hosts, true).flatMap<TemplateWrite & { details: string[] }>((item) => {
    const path = join(root, item.target);
    if (item.keepOnUpgrade && existsSync(path)) {
      kept.push(item.target);
      return [];
    }
    const current = item.keepOnUpgrade ? null : readWithVersion(path);
    const template = readTemplate(item.template);
    if (current === null) return [{ target: item.target, current, data: template, details: [] }];
    const { data, details } = upgradeTemplate(item, current.data, template);
    if (data.equals(current.data)) {
      kept.push(item.target);
      return [];
    }
    return [{ target: item.target, current, data, details }];
  });
  const backupDir = writeTemplates(root, writes);
  return {
    created: writes.filter((item) => !item.current).map((item) => item.target),
    updated: writes.filter((item) => item.current && !item.details.length).map((item) => item.target),
    merged: writes.filter((item) => item.details.length).map(({ target, details }) => ({ target, details })),
    kept, backupDir, workflowProblems: readWorkflow(root).problems,
  };
}

function upgradeTemplate(item: ProjectTemplate, current: Buffer, template: Buffer) {
  if (item.template === "gitignore") {
    const original = current.toString("utf8");
    const lines = new Set(original.split(/\r?\n/));
    const missing = template.toString("utf8").split(/\r?\n/).filter((line) => line && !line.startsWith("#") && !lines.has(line));
    if (!missing.length) return { data: current, details: [] };
    const newline = original.includes("\r\n") ? "\r\n" : "\n";
    const separator = original && !original.endsWith("\n") ? newline : "";
    const appended = Buffer.from(`${separator}${missing.join(newline)}${newline}`);
    return { data: Buffer.concat([current, appended]), details: missing.map((line) => `新增 ${line}`) };
  }
  if (item.target !== CONFIG_PATH && !item.shared) return { data: template, details: [] };
  const original = parseJson(current.toString("utf8"));
  if (original instanceof SyntaxError) throw new Error(`${item.target} 不是合法的 JSON（${original.message}）。请手工修复，或使用 knit init --force 恢复出厂模板。`);
  const defaults = JSON.parse(template.toString("utf8"));
  const result = item.shared ? mergeSettings(original, defaults.hooks, item.shared) : mergeConfig(original, defaults);
  return { data: result.details.length ? Buffer.from(`${JSON.stringify(result.value, null, 2)}\n`) : current, details: result.details };
}

interface TemplateHookGroup {
  matcher?: string;
  hooks: unknown[];
}

function mergeSettings(current: unknown, defaults: Record<string, [TemplateHookGroup]>, shared: SharedSettings) {
  if (!isJsonObject(current)) throw new Error(`${shared.target} 必须是 JSON 对象，请手工修复后再升级。`);
  const hooks = current.hooks === undefined ? {} : current.hooks;
  if (!isJsonObject(hooks)) throw new Error(`${shared.target} 的 hooks 必须是对象，请手工修复后再升级。`);
  const updated = { ...hooks };
  const details: string[] = [];
  shared.events.forEach((event) => {
    const groups = hooks[event] === undefined ? [] : hooks[event];
    if (!Array.isArray(groups)) throw new Error(`${shared.target} 的 hooks.${event} 必须是数组，请手工修复后再升级。`);
    const result = mergeHookGroups(groups, defaults[event]![0], shared);
    if (isDeepStrictEqual(groups, result.groups)) return;
    updated[event] = result.groups;
    details.push(`${result.action} ${event}`);
  });
  return { value: { ...current, hooks: updated }, details };
}

function mergeHookGroups(groups: unknown[], template: TemplateHookGroup, shared: SharedSettings) {
  const owned = (hook: unknown) => isLauncherHook(hook, shared);
  const first = groups.find((group) => isJsonObject(group) && Array.isArray(group.hooks) && group.hooks.some(owned));
  if (first === undefined) return { groups: [...groups, template], action: "新增" };
  const updated = groups.flatMap((group): unknown[] => {
    if (!isJsonObject(group) || !Array.isArray(group.hooks)) return [group];
    const index = group.hooks.findIndex(owned);
    if (index < 0) return [group];
    if (group === first && group.matcher === template.matcher) {
      const hooks = group.hooks.flatMap((hook: unknown, position) => {
        if (position === index) return template.hooks;
        return owned(hook) ? [] : [hook];
      });
      return [{ ...group, hooks }];
    }
    // matcher 改变时，以原来的 Knit 条目为界分组，保留两侧用户钩子的 matcher 和顺序。
    const withHooks = (hooks: unknown[]) => hooks.length ? [{ ...group, hooks }] : [];
    if (group !== first) return withHooks(group.hooks.filter((hook) => !owned(hook)));
    return [
      ...withHooks(group.hooks.slice(0, index)),
      template,
      ...withHooks(group.hooks.slice(index + 1).filter((hook) => !owned(hook))),
    ];
  });
  return { groups: updated, action: "更新" };
}
