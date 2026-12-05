/** 项目模板的安装、宿主识别和备份写入。 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { HOST_SPECS, type HostOptions, type SharedSettings } from "../contracts/host.js";
import { atomicWrite, readWithVersion } from "../infrastructure/fs.js";
import { CONFIG_PATH, isJsonObject } from "./project-config.js";
import { createTask, hasTasks } from "./task-store.js";

export interface ProjectTemplate {
  template: string;
  target: string;
  keepOnUpgrade?: boolean;
  shared?: SharedSettings;
}

/** `template` 相对模板目录，`target` 相对项目根。 */
export const CORE_TEMPLATES = [
  { template: "workflow.yaml", target: ".knit/workflow.yaml", keepOnUpgrade: true },
  { template: "agents/implement.md", target: ".knit/agents/implement.md", keepOnUpgrade: true },
  { template: "agents/review.md", target: ".knit/agents/review.md", keepOnUpgrade: true },
  { template: "agents/repro.md", target: ".knit/agents/repro.md", keepOnUpgrade: true },
  { template: "agents/investigate.md", target: ".knit/agents/investigate.md", keepOnUpgrade: true },
  { template: "config.json", target: CONFIG_PATH },
  // 模板的文件名不带点：npm 打包时不收名叫 .gitignore 的文件。
  { template: "gitignore", target: ".knit/.gitignore" },
] as const;

// 编译后位于 dist/application/，往上两级是根目录。
const TEMPLATE_DIR = new URL("../../assets/templates/", import.meta.url);

export interface InitResult {
  created: string[];
  restored: string[];
  kept: string[];
  /** 相对项目根，结尾不带 `/`；这一次没有备份时是 null。 */
  backupDir: string | null;
  /** 这一次建的初始化任务，`file` 相对项目根；没有建时是 null。 */
  task: { id: string; title: string; file: string } | null;
}

export function readTemplate(template: string): Buffer {
  return readFileSync(new URL(template, TEMPLATE_DIR));
}

export function projectTemplates(root: string, hosts: HostOptions, includeInstalled: boolean): ProjectTemplate[] {
  const bridges = HOST_SPECS.flatMap((host) => {
    const shared = "sharedSettings" in host ? host.sharedSettings : undefined;
    const items = host.templates.map((template) => {
      const target = `.${template}`;
      return { template, target, shared: target === shared?.target ? shared : undefined };
    });
    return hosts[host.id] || (includeInstalled && items.some((item) => item.shared
      ? installedEvents(root, item.shared).length > 0 : existsSync(join(root, item.target)))) ? items : [];
  });
  return [...CORE_TEMPLATES, ...bridges];
}

export interface TemplateWrite {
  target: string;
  data: Buffer;
  current: ReturnType<typeof readWithVersion>;
}

/** 所有待覆盖的原件均已备份后才开始写项目文件。 */
export function writeTemplates(root: string, writes: readonly TemplateWrite[]): string | null {
  const changed = writes.filter((item) => item.current !== null);
  const backupDir = changed.length ? `.knit/.runtime/backups/${timestamp(new Date())}` : null;
  if (backupDir) {
    mkdirSync(dirname(join(root, backupDir)), { recursive: true });
    mkdirSync(join(root, backupDir));
    changed.forEach((item) => {
      const backup = join(root, backupDir, item.target);
      mkdirSync(dirname(backup), { recursive: true });
      copyFileSync(join(root, item.target), backup);
    });
  }
  writes.forEach((item) => {
    const path = join(root, item.target);
    mkdirSync(dirname(path), { recursive: true });
    atomicWrite({ path, data: item.data, expectedSha256: item.current?.sha256 ?? null,
      mode: statSync(path, { throwIfNoEntry: false })?.mode ?? 0o666 });
  });
  return backupDir;
}

/** 普通安装只补缺失，强制安装还备份并恢复全部选中模板。 */
export function initProject(root: string, force = false, hosts: HostOptions = {}): InitResult {
  mkdirSync(join(root, ".knit", "standards"), { recursive: true });
  mkdirSync(join(root, ".knit", "tasks"), { recursive: true });
  const kept: string[] = [];
  const writes = projectTemplates(root, hosts, force).flatMap((item) => {
    const path = join(root, item.target);
    if (!force && existsSync(path)) {
      kept.push(item.target);
      return [];
    }
    const current = force ? readWithVersion(path) : null;
    const data = readTemplate(item.template);
    if (current?.data.equals(data)) {
      kept.push(item.target);
      return [];
    }
    return [{ target: item.target, data, current }];
  });
  return {
    created: writes.filter((item) => !item.current).map((item) => item.target),
    restored: writes.filter((item) => item.current).map((item) => item.target),
    kept,
    backupDir: writeTemplates(root, writes),
    task: hasTasks(root) ? null : createStandardsTask(root),
  };
}

export function initGuidance(root: string, hosts: HostOptions, force: boolean, kept: readonly string[]): string[] {
  const inspected = HOST_SPECS.map((host) => {
    const settings = "sharedSettings" in host ? host.sharedSettings : undefined;
    const installed = settings ? installedEvents(root, settings) : [];
    const missing = settings?.events.filter((event) => !installed.includes(event)) ?? [];
    return { host, settings, missing, complete: !missing.length && host.templates.every((template) => existsSync(join(root, `.${template}`))) };
  });
  const warnings = inspected.flatMap(({ host, settings, missing }) => {
    if (force || !hosts[host.id] || !settings || !kept.includes(settings.target) || !missing.length) return [];
    return [`警告：${settings.target} 保留了已有配置。运行 knit upgrade --${host.id} 合入缺少的 ${missing.join("、")} 钩子。`];
  });
  if (inspected.some((entry) => entry.complete)) return warnings;
  const commands = HOST_SPECS.toSorted((a, b) => a.optionOrder - b.optionOrder).map((host) => `knit init --${host.id}`).join(" / ");
  return [...warnings, `请按客户端运行 ${commands} 安装主会话桥接。Pi、Antigravity 可运行 knit workflow validate --env 检查派发环境；Qoder、WorkBuddy 使用宿主自身工具与原生子 Agent。`];
}

function installedEvents(root: string, shared: SharedSettings): string[] {
  const path = join(root, shared.target);
  if (!existsSync(path)) return [];
  try {
    const settings: unknown = JSON.parse(readFileSync(path, "utf8"));
    const hooks = isJsonObject(settings) ? settings.hooks : undefined;
    if (!isJsonObject(hooks)) return [];
    return shared.events.filter((event) => {
      const groups = hooks[event];
      return Array.isArray(groups) && groups.some((group) => isJsonObject(group) && Array.isArray(group.hooks) &&
        group.hooks.some((hook) => isLauncherHook(hook, shared)));
    });
  } catch {
    // 共享设置单独存在时，需要可辨认的 Knit 钩子才能认定宿主已安装。
    return [];
  }
}

/** 仅识别运行本宿主脚本的命令，用户钩子可以把同一路径作为普通参数。 */
export function isLauncherHook(hook: unknown, shared: SharedSettings): boolean {
  if (!isJsonObject(hook) || hook.type !== "command" || typeof hook.command !== "string") return false;
  const invocation = hook.command.trim().replace(/^exec[ \t]+/, "").replace(/^(?:\/\S*\/)?(?:sh|bash)[ \t]+/, "");
  const operand = /^(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s"';&|<>]+))(?:[ \t]+(?:[\w-]+|"[\w-]+"|'[\w-]+'))*$/.exec(invocation);
  const script = operand?.[1] ?? operand?.[2] ?? operand?.[3];
  return script === shared.launcher || script?.endsWith(`/${shared.launcher}`) === true;
}

function createStandardsTask(root: string): InitResult["task"] {
  const created = createTask(root, {
    title: "完善项目的开发规范",
    slug: "bootstrap-standards",
    verification: "self",
    priority: "P1",
    parent: null,
    dependsOn: [],
  }).created;
  // 没有上级和依赖，createTask 没有可以拒绝的地方。
  if (created === null) return null;
  const markdown = readFileSync(join(root, created.file), "utf8");
  const end = "\n---\n";
  // createTask 写的是开头字段加一份空的正文：开头字段留下，正文换成模板。
  atomicWrite({
    path: join(root, created.file),
    data: Buffer.from(
      `${markdown.slice(0, markdown.indexOf(end) + end.length)}\n${readTemplate("tasks/bootstrap-standards.md").toString("utf8")}`,
    ),
    mode: 0o644,
  });
  return created;
}

/** 本机时间的 `YYYYMMDD-HHMMSS-mmm`。 */
function timestamp(now: Date): string {
  const pad = (value: number, width = 2) => String(value).padStart(width, "0");
  return [
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`,
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`,
    pad(now.getMilliseconds(), 3),
  ].join("-");
}
