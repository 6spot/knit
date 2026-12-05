/** 从环节声明生成报告规则，并核对报告结尾 json 代码块里的字段。 */
import { isReportEnum, type ReportFieldType } from "../contracts/workflow.js";
import { linesOutsideFences } from "./markdown.js";
import { workflowPrompts, type WorkflowRoute, type WorkflowStage } from "./workflow.js";

/** 正文末尾的 Attention 小节位于机器结论代码块之前。 */
export function attentionSummary(report: string) {
  const body: string[] = [];
  let active = false;
  for (const [, line] of linesOutsideFences(report.split(/\r?\n/))) {
    if (/^ {0,3}#{1,6}\s/.test(line)) {
      active = /^ {0,3}#{1,6}\s+Attention\s*[:：]?\s*#*\s*$/i.test(line);
      continue;
    }
    if (active) body.push(line);
  }
  return body.join("\n").split(/^[ \t]*(?:[-*+] |\d+[.)] )/m)
    .map((item) => item.trim().replace(/\s*\n\s*/g, " "))
    .filter((item) => item && !/^无[。.]?$/.test(item)).slice(0, 2)
    .map((item) => item.length > 120 ? item.slice(0, 119) + "…" : item).join(" · ");
}

const unverified = /示例|举例|预期|期望|需求中的|如果|建议|计划|待验证|未验证|没有验证|待运行|(?:尚未|未|没有)(?:实际)?(?:运行|执行|测试)|沿用|上(?:次|轮|一轮)(?:的)?(?:结果|审查|报告|记录)|(?:验收要求|验收标准|完成条件)[：:]|(?:必须|须要|需要|应当|应该|应)通过/i;

/** 摘一条具体的验证结果。列表、表格和终端摘要均沿用原文中的命令与计数。 */
export function verificationEvidence(report: string): string | null {
  const prose = report.replace(/^([ \t]*)(`{3,}|~{3,})([^\n]*)\n([\s\S]*?)^\1\2[ \t]*\r?$/gm,
    (_block, _indent, _fence, language: string, body: string) => {
      if (!/^(?:text|console|tap|log)?$/i.test(language.trim())) return "";
      const stats = [...body.matchAll(/^[ \t]*[ℹ#][ \t]+(tests|pass|fail|cancelled|skipped|todo)[ \t]+(\d+)[ \t]*\r?$/gm)];
      return ["tests", "pass", "fail"].every((name) => stats.some((match) => match[1] === name))
        ? `结果：${stats.map((match) => `${match[1]} ${match[2]}`).join(" / ")}` : "";
    });
  const candidates = prose.split(/(?=^#{1,6} )/m).flatMap((section) => {
    if (section.startsWith("#") && unverified.test(section.split("\n", 1)[0]!)) return [];
    const lines = section.split(/\r?\n/).map((line) => line.trim().replace(/^(?:[-*+] |\d+[.)] )/, "").replaceAll("**", "")).filter(Boolean);
    return lines.flatMap((line, index) => evidenceLine(line, lines[index - 1]) ?? []);
  });
  return (candidates.find((entry) => entry.counts) ?? candidates[0])?.text ?? null;
}

function evidenceLine(line: string, previous?: string) {
  if (/^[#>{]/.test(line) || unverified.test(line)) return null;
  const result = /^(?:实际结果|验证结果|验证依据|依据|结果)[：:]\s*(.+)/.exec(line)?.[1];
  if (previous && unverified.test(previous) && (result || /[：:]$/.test(previous))) return null;
  const method = result && previous && /验证办法|命令|运行|执行/.test(previous) ? /`([^`]+)`/.exec(previous)?.[1] : undefined;
  const counts = /\bpass\s+\d+.*\bfail\s+\d+|\d+\s*(?:项|个|条)(?:测试)?(?:全部|全|均)?(?:通过|失败|跳过)|\d+\s*\/\s*\d+\s*(?:项|通过|passed)/i.test(line);
  const outcome = counts || /通过|失败|退出码\s*`?\d|\b(?:passed|failed)\b/i.test(line);
  const subject = /`(?!pass`|verdict`|changes_requested`|blocked`)[^`]+`|(?:测试|用例|场景)[「“]|已通过(?:测试|验证)|(?:测试|用例|检查|校验).*(?:通过|失败)|\b(?:npm (?:test|run)|node --test|pytest)\b/.test(line);
  const observed = /实测|验证了|核对了|确认了|(?:输出|返回|得到)(?:为)?\s*[`"「“\d]/.test(result ?? line);
  if (!(outcome && (method || subject || counts)) && !(observed && (result || subject))) return null;
  const text = (result ?? line).replace(/^\|\s*|\s*\|$/g, "").replace(/\s+\|\s+/g, " → ").replaceAll("`", "");
  return { counts, text: method ? `${method} → ${text}` : text };
}

const SCALAR_WORDING = {
  string: "字符串",
  "string[]": "字符串数组",
  paths: "路径数组",
  bool: "true 或 false",
} as const;

/** 接在系统提示末尾的一段；同样的输入得到逐字相同的输出。 */
export function stageRules(workflow: WorkflowRoute, stage: WorkflowStage, worktreeEnabled = true): string {
  // 和结束一次执行时核对的受保护文件是同一批。
  const guarded = [
    ".knit/standards/ 下的文件",
    ".knit/workflow.yaml",
    ".knit/config.json",
    ...workflowPrompts(workflow),
  ];
  const fields = Object.entries(stage.report);
  return [
    "<rules>",
    "- 不要提交，也不要切换或新建分支。结束时 HEAD 变了，这次执行记为失败。",
    ...(stage.executors.length > 1 ? ["- 本批次的执行者共用 Worktree。请只读检查，把需要的修改写进报告，交给主会话汇总。"] : []),
    `- 不要修改这些文件，改了这次执行记为失败：${guarded.join("、")}。`,
    "- 你的最后一条消息就是这个环节的报告，会原样交给下一个环节和用户。",
    ...(fields.length === 0
      ? []
      : [
          "- 报告的结尾放一个 json 代码块，给出这些字段：",
          ...fields.map(([name, type]) => `  - ${name}：${wordingOf(type)}`),
        ]),
    ...(worktreeEnabled
      ? []
      : [
          fields.length === 0
            ? "- 报告的结尾放一个 json 代码块，用 changedPaths 列出本轮实际改动的具体文件，以项目根为基准。只读参考文件不列入，没有改动写 []。"
            : "- 在报告结尾的同一个 json 代码块中用 changedPaths 列出本轮实际改动的具体文件，以项目根为基准。只读参考文件不列入，没有改动写 []。",
        ]),
    "</rules>",
  ].join("\n");
}

function wordingOf(type: ReportFieldType): string {
  return isReportEnum(type) ? `${type.join("、")} 之一` : SCALAR_WORDING[type];
}

export type ReportRead =
  | { readonly fields: Record<string, unknown>; readonly problems: readonly [] }
  | { readonly fields: null; readonly problems: readonly string[] };

/**
 * `declared` 是环节的 `report`，`text` 是报告全文。
 * 没有声明字段时不读代码块；没有声明的字段原样留在 `fields` 里。
 */
export function readReport(declared: Readonly<Record<string, ReportFieldType>>, text: string): ReportRead {
  if (Object.keys(declared).length === 0) return { fields: {}, problems: [] };
  const block = lastFenceContent(text);
  const fields = block === null ? null : jsonObject(block);
  if (fields === null) return { fields: null, problems: ["报告结尾没有能解析的 json 代码块"] };
  const problems = Object.entries(declared).flatMap(([name, type]) => fieldProblem(name, type, fields) ?? []);
  return problems.length > 0 ? { fields: null, problems } : { fields, problems: [] };
}

/** 一次执行的结果：结论（环节不要结论时是 null）或者失败原因。 */
export interface ReportOutcome {
  readonly verdict: string | null;
  readonly failure: string | null;
}

/**
 * 执行者做完一轮之后，从它的最后一条消息得出结果。
 * `outcome` 是 null 表示报告读不出来，`problems` 里是原因，可以要求补报。
 */
export function reportOutcome(
  declared: Readonly<Record<string, ReportFieldType>>,
  text: string,
): { readonly outcome: ReportOutcome | null; readonly problems: readonly string[] } {
  if (text.trim() === "") return { outcome: null, problems: ["执行者没有给出报告"] };
  const read = readReport(declared, text);
  if (read.fields === null) return { outcome: null, problems: read.problems };
  const verdict = Object.hasOwn(declared, "verdict") ? read.fields.verdict : null;
  return { outcome: { verdict: typeof verdict === "string" && verdict !== "" ? verdict : null, failure: null }, problems: [] };
}

/** 模型请求出错、Pi 自己重试之后仍然失败时的结果；`reason` 是模型服务给的原因。 */
export function modelFailure(reason: string | undefined): ReportOutcome {
  return { verdict: null, failure: `执行者出错：${reason?.trim() || "没有给出原因"}` };
}

/** 报告读不出来时发给执行者的消息：在同一个会话里补报一次，不重做。 */
export function reportRetryMessage(problems: readonly string[]): string {
  return [
    "上一条消息里的报告读不出来：",
    ...problems.map((problem) => `- ${problem}`),
    "请只重新输出完整的报告，结尾带上 json 代码块。不要修改文件，不要重新做一遍。",
  ].join("\n");
}

/** 只认独占一行的闭围栏，JSON 字符串中的围栏和转义换行均保留为内容。 */
function lastFenceContent(text: string, requireEnd = false): string | null {
  let open: RegExpExecArray | undefined;
  let end: number | undefined;
  let afterFence = 0;
  for (const marker of text.matchAll(/(?:^|\n)( {0,3})(`{3,}|~{3,})([^\n]*)/g)) {
    const [, indent, fence, info] = marker;
    if (open && end === undefined) {
      if (fence!.startsWith(open[2]!) && /^[ \t]*\r?$/.test(info!)) {
        end = marker.index;
        afterFence = end + marker[0].length;
      }
      continue;
    }
    if (indent || (fence![0] === "`" && info!.includes("`"))) continue;
    open = marker;
    end = undefined;
  }
  if (open === undefined || end === undefined || (requireEnd && text.slice(afterFence).trim() !== "")) return null;
  return text.slice(open.index + open[0].length, end);
}

function jsonObject(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

function pathList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string" && item !== "");
}

/** 共享检出以本轮报告末尾的具体文件清单认领改动。 */
export function reportedPaths(text: string): readonly string[] {
  const block = lastFenceContent(text, true);
  const paths = block === null ? undefined : jsonObject(block)?.changedPaths;
  return pathList(paths) ? paths : [];
}

function fieldProblem(name: string, type: ReportFieldType, fields: Record<string, unknown>): string | null {
  if (!Object.hasOwn(fields, name)) return `报告缺少字段 ${name}`;
  const value = fields[name];
  const strings = Array.isArray(value) && value.every((item) => typeof item === "string");
  if (isReportEnum(type)) {
    return typeof value === "string" && type.includes(value) ? null : `报告的字段 ${name} 只能是 ${type.join("、")}`;
  }
  if (type === "string") return typeof value === "string" ? null : `报告的字段 ${name} 应当是字符串`;
  if (type === "string[]") return strings ? null : `报告的字段 ${name} 应当是字符串数组`;
  if (type === "paths") return pathList(value) ? null : `报告的字段 ${name} 应当是路径数组`;
  return typeof value === "boolean" ? null : `报告的字段 ${name} 应当是 true 或 false`;
}
