import { basename } from "node:path";
import type { CallExpr, Node, Word, WordPart } from "sh-syntax";
import { shellQuote } from "../infrastructure/process.js";

export type RunAction = { action: "start" | "cancel"; taskId: string; member?: true; needsReceipt?: true };

type HostCommand =
  | { kind: "session"; offset: number }
  | { kind: "start" | "validateEnv"; offset: number; explicit: boolean };

const escapes: Record<string, string> = { a: "\x07", b: "\b", e: "\x1b", E: "\x1b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v", "\\": "\\", "'": "'", '"': '"' };

function ansiLiteral(text: string): string | null {
  const chars = [...text.matchAll(/[^\\]+|\\(x[\da-fA-F]{1,2}|u[\da-fA-F]{1,4}|U[\da-fA-F]{1,8}|[0-7]{1,3}|[\s\S]?)/g)].map(([raw, escape]: string[]) => {
    if (escape === undefined) return raw;
    if (escapes[escape] !== undefined) return escapes[escape];
    const unicode = /^[uU]/.test(escape);
    const value = /^[xuU]/.test(escape) ? parseInt(escape.slice(1), 16) : parseInt(escape, 8);
    // 非 ASCII 字节的含义由 shell 的 locale 决定，NUL 也不能进入 argv。
    return value > 0 && value <= (unicode ? 0x10ffff : 127) ? String.fromCodePoint(value) : null;
  });
  return chars.includes(null) ? null : chars.join("");
}

/** 只读取静态参数。命令替换由语法树单独遍历。 */
function literal(parts: WordPart[], quoted = false): string | null {
  const values = parts.map((part): string | null => {
    if (part.type === "SglQuoted") return part.dollar ? ansiLiteral(part.value) : part.value;
    if (part.type === "DblQuoted" && !part.dollar) return literal(part.parts, true);
    if (part.type !== "Lit") return null;
    if (!quoted && /[*?\[{}~]/.test(part.value)) return null;
    return part.value.replace(quoted ? /\\([$`"\\\n])/g : /\\([\s\S])/g, (_, char: string) => char === "\n" ? "" : char);
  });
  return values.includes(null) ? null : values.join("");
}

type Argument = { value: string | null; raw: string; word: Word; virtual?: boolean };
const wrapperOptions: Record<string, string[]> = {
  env: ["-u", "--unset", "-C", "--chdir", "-P", "-a", "--argv0"], command: [], exec: ["-a"], nohup: [],
  nice: ["-n", "--adjustment"], timeout: ["-s", "--signal", "-k", "--kill-after"], caffeinate: ["-t", "-w"],
};
const bundledWrapperOption: Partial<Record<string, RegExp>> = {
  env: /^-[iv0]+[uCPa]$/, exec: /^-[cl]+a$/, timeout: /^-[fpv]+[sk]$/, caffeinate: /^-[dimsu]+[tw]$/,
};

function executableIndex(args: Argument[], start = 0): { args: Argument[]; index: number } | null {
  const wrapper = basename(args[start]?.value ?? "");
  if (!Object.hasOwn(wrapperOptions, wrapper)) return { args, index: start };
  for (let i = start + 1; i < args.length; i++) {
    const arg = args[i]!.value;
    if (wrapper === "command" && /^-[pvV]*[vV][pvV]*$/.test(arg ?? "")) break;
    const splitOption = wrapper === "env" && arg?.match(/^(?:-[iv0]*S|--split-string(?:=|$))/)?.[0];
    if (splitOption && arg !== null) {
      const body = arg === splitOption && !arg.endsWith("=") ? args[++i]?.value : arg.slice(splitOption.length);
      const split = body === undefined || body === null ? null : splitEnvArguments(body, args[start]!.word);
      if (split === null) return null;
      return executableIndex([...args.slice(0, start + 1), ...split, ...args.slice(i + 1)], start);
    }
    if (wrapperOptions[wrapper]!.includes(arg ?? "") || bundledWrapperOption[wrapper]?.test(arg ?? "")) { i++; continue; }
    if (arg === "--") {
      if (wrapper === "env") {
        while (/^[A-Za-z_]\w*=/.test(args[i + 1]?.value ?? args[i + 1]?.raw ?? "")) i++;
      }
      return executableIndex(args, i + (wrapper === "timeout" ? 2 : 1));
    }
    if (arg?.startsWith("-") || (wrapper === "env" && /^[A-Za-z_]\w*=/.test(arg ?? args[i]!.raw))) continue;
    return executableIndex(args, i + (wrapper === "timeout" ? 1 : 0));
  }
  return { args, index: -1 };
}

// env 自己拆词。只展开普通字符与成对引号；其余 env 专有语法保守处理。
function splitEnvArguments(body: string, word: Word): Argument[] | null {
  const tokens = body.match(/[ \t]+|(?:[\p{L}\p{N}_./:=,@%+\-]|'[^'\\\n]*'|"[^"$\\\n]*")+/gu) ?? [];
  if (tokens.join("") !== body) return null;
  return tokens.filter((raw) => !/^[ \t]/.test(raw)).map((raw) => ({
    raw, value: raw.replace(/'([^']*)'|"([^"]*)"/g, (_, a: string | undefined, b: string) => a ?? b), word, virtual: true,
  }));
}

// shell 遇到脚本路径后，剩余选项都交给该脚本。
function shellScriptArgument(args: Argument[], i: number, commandString = false): number | null {
  const arg = args[i]?.value;
  if (arg === undefined) return -1;
  if (arg === null) return null;
  if (arg === "--" || arg === "-") return commandString ? i + 1 : -1;
  if (!/^[+-]/.test(arg)) return commandString ? i : -1;
  const hasValue = /^[+-][a-zA-Z]*[oO]$/.test(arg) || ["--rcfile", "--init-file", "--emulate"].includes(arg);
  return shellScriptArgument(args, i + (hasValue ? 2 : 1), commandString || /^-[a-zA-Z]*c[a-zA-Z]*$/.test(arg));
}

type Edit = { start: number; end: number; text: string };
type Script = { kind: "script"; text: string; words: Word[] };
type CommandCheck = HostCommand | { kind: "delivery"; edits: Edit[] } | Script | ReturnType<typeof indirect>;

function stripQuotes(text: string): string {
  return text.replace(/['"]/g, "");
}

function indirect(context: string, mentionsKnit = context.includes("knit")) {
  return { kind: "indirect" as const, start: mentionsKnit && /run[\s\S]*start/.test(context) };
}

function inspectCall(call: CallExpr, source: string, context: string, index: (byte: number) => number, onRun: (action: RunAction) => void): CommandCheck | null {
  const resolved = executableIndex(call.args.map((word) => ({ word, raw: source.slice(index(word.start), index(word.end)), value: literal(word.parts) })));
  if (resolved === null) return { kind: "indirect", start: true };
  const args = resolved.args;
  const executable = args[resolved.index];
  if (!executable) return null;
  if (executable.value === null) return indirect(context, stripQuotes(source).includes("knit"));
  const name = basename(executable.value);
  const words = args.slice(resolved.index + 1);
  if (name === "source" || name === ".") return indirect(context);
  if (name === "eval" || ["sh", "bash", "zsh", "dash", "ksh"].includes(name)) {
    const start = name === "eval" ? Number(words[0]?.value === "--") : shellScriptArgument(words, 0);
    if (start === -1 || start === null) return indirect(context);
    const body = name === "eval" ? words.slice(start) : words.slice(start, start + 1);
    if (body.some((arg) => arg.value === null)) return indirect(context);
    return { kind: "script", text: body.map((arg) => arg.value).join(" "), words: body.some((arg) => arg.virtual) ? [] : body.map((arg) => arg.word) };
  }
  if (name !== "knit") return null;
  const action = words[1]?.value;
  const run = words[0]?.value === "run" && (action === "start" || action === "cancel");
  if (run && action === "start" && words.length === 3 && ["--help", "-h"].includes(words[2]?.value ?? "")) return null;
  const { operands, flags, directories } = knitArguments(words, run
    ? ["--model", "--thinking", "--instruction", "--instruction-file", "--stage", "--dir", "--run"] : undefined);
  const taskId = operands[2];
  if (run && taskId && operands.length === 3 && taskId !== "-h" && !flags.has("--help")) {
    if (!flags.has("--run")) onRun({ action, taskId });
    else if (action === "cancel") onRun({ action, taskId, member: true });
  }
  if (operands[0] === "deliver") {
    return { kind: "delivery", edits: directories.map((arg) => ({
      start: index(arg.word.start), end: index(arg.word.end), text: `"${arg.raw}"`,
    })) };
  }
  const offset = index(executable.word.start);
  const select = operands[0] === "context" && (flags.has("--use") || flags.has("--unuse"));
  const newTask = operands[0] === "task" && operands[1] === "new";
  if (select || newTask) return { kind: "session", offset };
  const start = operands[0] === "run" && operands[1] === "start";
  const validateEnv = operands[0] === "workflow" && operands[1] === "validate" && flags.has("--env");
  if (!start && !validateEnv) return null;
  const explicit = call.assigns.some((assign) => assign.name?.value === "KNIT_SESSION_AGENT") ||
    args.slice(0, resolved.index).some((arg) => (arg.value ?? arg.raw).startsWith("KNIT_SESSION_AGENT="));
  return { kind: start ? "start" : "validateEnv", offset, explicit };
}

function knitArguments(words: Argument[], valueFlags = ["--dir", "--authorization", "--message", "--message-file", "--use"]) {
  const flags = new Set<string>();
  const operands: (string | null)[] = [];
  const directories: Argument[] = [];
  for (let i = 0; i < words.length; i++) {
    const input = words[i]!;
    const word = input.value;
    if (word === "--") {
      operands.push(...words.slice(i + 1).map((arg) => arg.value));
      break;
    }
    const flag = word?.split("=", 1)[0] ?? /^"?(--[\w-]+)=/.exec(input.raw)?.[1];
    if (flag && valueFlags.includes(flag)) {
      const arg = word === flag ? words[++i] : input;
      // 将裸目录变量作为单个路径传给 CLI，保留包含空格的目录名。
      if (flag === "--dir" && arg && /^(?:--dir=)?\$(?:[A-Za-z_]\w*|\{[A-Za-z_]\w*\})$/.test(arg.raw)) directories.push(arg);
      flags.add(flag);
      continue;
    }
    if (!word?.startsWith("--")) {
      operands.push(word);
      continue;
    }
    flags.add(word);
  }
  return { flags, operands, directories };
}

// 仅展开、转义和 Knit 名称（含引号拼接）可能引入受检查的调用。
export function canSkipHostCommand(command: string): boolean {
  return !/knit|[$`\\]/i.test(stripQuotes(command));
}

async function inspectHost(command: string, environment: Partial<Record<HostCommand["kind"], string>> = {}) {
  const runActions: RunAction[] = [];
  if (canSkipHostCommand(command)) return { command, hasStart: false, runActions };
  const starts: boolean[] = [];
  const { parse, createSourceIndex, walk, BinCmdOperator } = await import("sh-syntax");
  async function inspect(source: string): Promise<string> {
    const tree = await parse(source).catch(() => null);
    if (tree === null) {
      const check = indirect(stripQuotes(source));
      if (check.start) starts.push(true);
      return source;
    }
    const nested: Script[] = [];
    const edits: Edit[] = [];
    const index = createSourceIndex(source);
    const pipelines = new WeakMap<Node, Node>();
    walk(tree, (node, parent) => {
      const enclosing = parent ? pipelines.get(parent) : undefined;
      if (node.type === "BinaryCmd" && (node.op === BinCmdOperator.Pipe || node.op === BinCmdOperator.PipeAll)) pipelines.set(node, enclosing ?? node);
      if (node.type === "Stmt" && enclosing) pipelines.set(node, enclosing);
      if (node.type !== "CallExpr") return;
      const scope = enclosing ?? parent ?? node;
      const call = inspectCall(node, source, stripQuotes(source.slice(index(scope.start), index(scope.end))), index, (action) => {
        // 复合命令的成功退出码可能来自另一条语句，结果钩子须再核对 Knit 回执。
        const stmt = tree.stmts[0];
        const direct = source === command && tree.stmts.length === 1 && stmt?.cmd === node && !stmt.negated && !stmt.background;
        runActions.push(direct ? action : { ...action, needsReceipt: true });
      });
      if (call === null) return;
      if (call.kind === "script") { nested.push(call); return; }
      if (call.kind === "indirect") {
        if (call.start) starts.push(true);
        return;
      }
      if (call.kind === "delivery") {
        edits.push(...call.edits);
        return;
      }
      if (call.kind === "start") starts.push(true);
      if (call.kind !== "session" && call.explicit) return;
      const env = environment[call.kind];
      if (env) edits.push({ start: call.offset, end: call.offset, text: `env ${env} ` });
    });
    for (const script of nested) {
      const updated = await inspect(script.text);
      if (updated === script.text || !script.words.length) continue;
      script.words.forEach((word, i) => edits.push({
        start: index(word.start), end: index(word.end), text: i === 0 ? shellQuote(updated) : "",
      }));
    }
    return edits.sort((a, b) => b.start - a.start).reduce((text, edit) =>
      text.slice(0, edit.start) + edit.text + text.slice(edit.end), source);
  }
  return { command: await inspect(command), hasStart: starts.length > 0, runActions };
}

export async function inspectHostCommand(command: string, environment: Partial<Record<HostCommand["kind"], string>> = {}) {
  const { command: updated, runActions } = await inspectHost(command, environment);
  return { command: updated, ...(runActions.length && { runActions }) };
}

export async function checkHostCommand(command: string,
  environment: Partial<Record<HostCommand["kind"], string>> = {},
  options: { readonly rejectStartReason?: string } = {}) {
  const { command: updated, hasStart } = await inspectHost(command, environment);
  return { command: updated, reason: hasStart ? options.rejectStartReason ?? null : null };
}
