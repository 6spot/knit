import { statSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { HostOptions, SharedSettings } from "../contracts/host.js";
import { isRecord, parseJson, sha256Bytes } from "../contracts/primitives.js";
import { CONFIG_PATH } from "../contracts/task.js";
import { applyTemplates, hasLauncherHook, isLauncherHook, type ProjectTemplate } from "./init.js";
import { mergeConfig, readWorkflow } from "./project-config.js";

export function upgradeProject(root: string, hosts: HostOptions = {}) {
  if (!statSync(join(root, ".knit"), { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error("这个项目里没有 .knit/ 目录，请先运行 knit init");
  }
  const plan = applyTemplates(root, hosts, true, (item) => item.keepOnUpgrade === true, upgradeTemplate);
  return { ...plan, workflowProblems: readWorkflow(root).problems };
}

// latin1 逐字节往返，避免解码时改动 CRLF 以外的内容。
function agentHash(data: Buffer): string {
  return sha256Bytes(Buffer.from(data.toString("latin1").replaceAll("\r\n", "\n"), "latin1"));
}

function upgradeTemplate(item: ProjectTemplate, current: Buffer, template: Buffer) {
  if (item.agentHashes) {
    const hash = agentHash(current);
    if (hash === agentHash(template)) return { data: current, details: [] };
    if (!item.agentHashes.includes(hash)) return "customized";
    return { data: template, details: [] };
  }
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
  if (!isRecord(current)) throw new Error(`${shared.target} 必须是 JSON 对象，请手工修复后再升级。`);
  const hooks = current.hooks === undefined ? {} : current.hooks;
  if (!isRecord(hooks)) throw new Error(`${shared.target} 的 hooks 必须是对象，请手工修复后再升级。`);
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
  const first = groups.find((group) => hasLauncherHook(group, shared));
  if (first === undefined) return { groups: [...groups, template], action: "新增" };
  const updated = groups.flatMap((group): unknown[] => {
    if (!isRecord(group) || !Array.isArray(group.hooks)) return [group];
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
