/** 项目模板的安装、宿主识别和备份写入。 */
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { HOST_SPECS, type HostOptions, type SharedSettings } from "../contracts/host.js";
import { atomicWrite, readWithVersion } from "../infrastructure/fs.js";
import { isRecord } from "../contracts/primitives.js";
import { CONFIG_PATH, RUNTIME_DIR, TASKS_DIR } from "../contracts/task.js";
import { WORKFLOW_CONFIG_PATH } from "../contracts/workflow.js";
import { STANDARDS_DIR } from "../domain/standards.js";
import { createTask, hasTasks } from "./task-store.js";

export interface ProjectTemplate {
  template: string;
  target: string;
  keepOnUpgrade?: boolean;
  agentHashes?: readonly string[];
  shared?: SharedSettings;
}

// 按角色登记内置原件的 SHA-256（CRLF 转 LF）。发布新模板时只追加，保留旧版指纹。
const AGENT_TEMPLATE_HASHES = {
  "agents/implement.md": [
    "e0a7775dde059167e81e32f0764b49a8ca28d0999b9c585e90bd456654d2b20a",
    "6d709ea0b990bc7226d200133cebc2237b2fe4ec89d154cd95a8521f86d35a18",
    "4cf20f1537763ad3657a9180b092971139c6ba1e72279d83ff978c87796948b9",
    "da02d8b5cea512dcf58f464dd0b786aa95b22661dcfcf961c1fb9a15bc2bedd4",
    "e0a89c82ac2bef61fb1cc35fb2b0cae95921a6b28f1879bf5d02c3bcd739086f",
    "3628b417d2f9da541e64564a6b421d1ed482b5016b0f1eb89648d95e2f11fe3f",
    "f07cc7631ee53c439bd2ec5994b709744b7e0421d7e78d71db02b537eb97db64",
    "919a4b1d4c275defb4de94067394a2a040559cd79b46125cb89c42db0b2103e2",
  ],
  "agents/review.md": [
    "e212bc6a3d2d55aa6a665cb4734bad3361ed75ba61ace2f6f55ea308f847d9e8",
    "2c52ce7474ff1b414df355f2f1a0cbf7a51614a4cc9a77d6cffdc603986e25e0",
    "53e3fdbb06cfff82a09ee7e9faabb812b20e7ba007d3ef08a51269d163f64e5c",
    "660aa9eafa544956637339e86610f679460ef42a3bcba39a769735004f9fd3bf",
    "d47f8cbfec908e8a124322f42f7fab898ca38654624d2c514238c02e0e08a4af",
    "c36635d6614d2331ed32d45a368703739bf32279cbd36e0318e4aae2ddacebbf",
    "801ff553db8afe92c37301ffd82f4459ca63b2dc01c1a8b7c4846d9c149d2942",
    "75d274263eb830c37c02a1090b9d01e55272867f35da660537e120eb6630a8bf",
    "57bd551643aaecfce410790769e61e5a289a24df3df825b3af09ae441468f44a",
    "751e35eec49a753b78aa766424eaa46f4873bd5380ea1fd316e72cb6fd1a4930",
    "185d86ed02153aac0586e6b43c457870afb69ae7792a0aa61a185168208c48fa",
  ],
  "agents/repro.md": [
    "292379c46e55911d0d44128e178988bd666d820b39eee1350091a4a22ae2c043",
  ],
  "agents/investigate.md": [
    "e85369ecb7e59cba02fccf867544537ed2d9304b64f43d219be79c389b69baf1",
    "d95c71fd5055af23c327f1df36fe9a5595e8fed00cf00817f666106a8bc3f92a",
  ],
};

/** `template` 相对模板目录，`target` 相对项目根。 */
export const CORE_TEMPLATES = [
  { template: "workflow.yaml", target: WORKFLOW_CONFIG_PATH, keepOnUpgrade: true },
  ...Object.entries(AGENT_TEMPLATE_HASHES).map(([template, agentHashes]) => ({
    template, target: `.knit/${template}`, agentHashes,
  })),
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

function readTemplate(template: string): Buffer {
  return readFileSync(new URL(template, TEMPLATE_DIR));
}

function projectTemplates(root: string, hosts: HostOptions, includeInstalled: boolean): ProjectTemplate[] {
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

interface TemplateWrite {
  target: string;
  data: Buffer;
  current: ReturnType<typeof readWithVersion>;
}

/** 所有待覆盖的原件均已备份后才开始写项目文件。 */
function writeTemplates(root: string, writes: readonly TemplateWrite[]): string | null {
  const changed = writes.filter((item) => item.current !== null);
  const backupDir = changed.length ? `${RUNTIME_DIR}/backups/${timestamp(new Date())}` : null;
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

export function applyTemplates(root: string, hosts: HostOptions, includeInstalled: boolean,
  keepExisting: (item: ProjectTemplate) => boolean,
  upgrade?: (item: ProjectTemplate, current: Buffer, template: Buffer) => "customized" | { data: Buffer; details: string[] }) {
  const customized: string[] = [];
  const linked: string[] = [];
  const kept: string[] = [];
  const writes = projectTemplates(root, hosts, includeInstalled).flatMap<TemplateWrite & { details: string[] }>((item) => {
    const path = join(root, item.target);
    if (upgrade && item.agentHashes && [join(root, ".knit"), dirname(path), path].some((entry) =>
      lstatSync(entry, { throwIfNoEntry: false })?.isSymbolicLink())) {
      linked.push(item.target);
      return [];
    }
    const keep = keepExisting(item);
    if (keep && existsSync(path)) {
      kept.push(item.target);
      return [];
    }
    const current = keep ? null : readWithVersion(path);
    const template = readTemplate(item.template);
    const result = current && upgrade ? upgrade(item, current.data, template) : { data: template, details: [] };
    if (result === "customized") {
      customized.push(item.target);
      return [];
    }
    if (current?.data.equals(result.data)) {
      kept.push(item.target);
      return [];
    }
    return [{ target: item.target, current, ...result }];
  });
  return {
    created: writes.filter((item) => !item.current).map((item) => item.target),
    updated: writes.filter((item) => item.current && !item.details.length).map((item) => item.target),
    merged: writes.filter((item) => item.details.length).map(({ target, details }) => ({ target, details })),
    kept, customized, linked, backupDir: writeTemplates(root, writes),
  };
}

/** 普通安装只补缺失，强制安装还备份并恢复全部选中模板。 */
export function initProject(root: string, force = false, hosts: HostOptions = {}): InitResult {
  mkdirSync(join(root, STANDARDS_DIR), { recursive: true });
  mkdirSync(join(root, TASKS_DIR), { recursive: true });
  const plan = applyTemplates(root, hosts, force, () => !force);
  return {
    created: plan.created, restored: plan.updated, kept: plan.kept, backupDir: plan.backupDir,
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
  const ordered = HOST_SPECS.toSorted((a, b) => a.optionOrder - b.optionOrder);
  const names = (native: boolean) => ordered.filter((host) => (host.dispatchMode === "native") === native).map((host) => host.displayName).join("、");
  const commands = ordered.map((host) => `knit init --${host.id}`).join(" / ");
  return [...warnings, `请按客户端运行 ${commands} 安装主会话桥接。${names(false)} 可运行 knit workflow validate --env 检查派发环境；${names(true)} 使用宿主自身工具与原生子 Agent。`];
}

function installedEvents(root: string, shared: SharedSettings): string[] {
  const path = join(root, shared.target);
  if (!existsSync(path)) return [];
  try {
    const settings: unknown = JSON.parse(readFileSync(path, "utf8"));
    const hooks = isRecord(settings) ? settings.hooks : undefined;
    if (!isRecord(hooks)) return [];
    return shared.events.filter((event) => {
      const groups = hooks[event];
      return Array.isArray(groups) && groups.some((group) => hasLauncherHook(group, shared));
    });
  } catch {
    // 共享设置单独存在时，需要可辨认的 Knit 钩子才能认定宿主已安装。
    return [];
  }
}

export function hasLauncherHook(group: unknown, shared: SharedSettings): boolean {
  return isRecord(group) && Array.isArray(group.hooks) && group.hooks.some((hook) => isLauncherHook(hook, shared));
}

/** 仅识别运行本宿主脚本的命令，用户钩子可以把同一路径作为普通参数。 */
export function isLauncherHook(hook: unknown, shared: SharedSettings): boolean {
  if (!isRecord(hook) || hook.type !== "command" || typeof hook.command !== "string") return false;
  const invocation = hook.command.trim().replace(/^exec[ \t]+/, "").replace(/^(?:\/\S*\/)?(?:sh|bash)[ \t]+/, "");
  const operand = /^(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s"';&|<>]+))(?:[ \t]+(?:[\w-]+|"[\w-]+"|'[\w-]+'))*$/.exec(invocation);
  const script = operand?.[1] ?? operand?.[2] ?? operand?.[3];
  return script === shared.launcher || script?.endsWith(`/${shared.launcher}`) === true;
}

function createStandardsTask(root: string): InitResult["task"] {
  return createTask(root, {
    title: "完善项目的开发规范",
    slug: "bootstrap-standards",
    requirement: readTemplate("tasks/bootstrap-standards.md").toString("utf8").replace(/\n$/, ""),
    verification: "self",
    priority: "P1",
    parent: null,
    dependsOn: [],
  }).created;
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
