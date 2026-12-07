/**
 * 需求部分里「完成条件」的行为场景和「待澄清」的未决项：纯函数，输入是 task.md 的需求部分。
 */

import { CONFIG_PATH, type TaskFrontmatter } from "../contracts/task.js";
import { WORKFLOW_CONFIG_PATH } from "../contracts/workflow.js";
import { levelTwoSections, linesOutsideFences } from "./markdown.js";
import { STANDARDS_DIR } from "./standards.js";
import { REFERENCES_HEADING } from "./task.js";

/** task.md「待澄清」区段：固定二级标题，位置在完成条件之后、相关资料之前。 */
export const CLARIFY_HEADING = "## 待澄清";
/** 未决项行前缀（区分大小写，必须顶格）；缩进或大小写变体不作为未决项。 */
export const CLARIFY_BLOCKING_PREFIX = "- [blocking] ";
export const CLARIFY_ASSUMED_PREFIX = "- [assumed] ";

/** 「待澄清」区段解析结果：计数与错误消息所需的前 3 条 blocking 正文。 */
export interface ClarifyState {
  blocking: number;
  assumed: number;
  /** 前 3 条 blocking 项正文，单条最多 120 字符；超出以省略号结尾。 */
  blockingItems: string[];
}

/** 单条未决项截断：按码点计 120 字符，超出用省略号占位。 */
function clarifyItemText(text: string): string {
  const chars = Array.from(text.trim());
  return chars.length > 120 ? `${chars.slice(0, 119).join("")}…` : chars.join("");
}

/**
 * 解析需求部分的「待澄清」区段：只认固定标题与顶格前缀，
 * 区段到下一个一级／二级标题为止。无区段、空区段或只有 assumed 不阻挡 ready。
 */
export function clarifyStateOf(taskMarkdown: string): ClarifyState {
  let inSection = false;
  let blocking = 0;
  let assumed = 0;
  const blockingItems: string[] = [];
  for (const [, line] of linesOutsideFences(taskMarkdown.split(/\r?\n/))) {
    if (line.trimEnd() === CLARIFY_HEADING) {
      inSection = true;
      continue;
    }
    if (!inSection) continue;
    if (/^#{1,2}\s/.test(line)) break;
    if (line.startsWith(CLARIFY_BLOCKING_PREFIX)) {
      blocking += 1;
      if (blockingItems.length < 3) blockingItems.push(clarifyItemText(line.slice(CLARIFY_BLOCKING_PREFIX.length)));
    } else if (line.startsWith(CLARIFY_ASSUMED_PREFIX)) {
      assumed += 1;
    }
  }
  return { blocking, assumed, blockingItems };
}

/** task.md「完成条件」区段：固定二级标题；其下的 Requirement／Scenario 是行为场景。 */
export const ACCEPTANCE_HEADING = "## 完成条件";
/** 三级标题固定前缀（半角冒号加一个空格）。 */
export const REQUIREMENT_PREFIX = "Requirement: ";
/** 四级标题固定前缀（半角冒号加一个空格）。 */
export const SCENARIO_PREFIX = "Scenario: ";

export type ScenarioStepKeyword = "GIVEN" | "WHEN" | "THEN" | "AND";

export interface ScenarioStep {
  keyword: ScenarioStepKeyword;
  /** 关键字之后的正文；`- WHEN …` 与 `- **WHEN** …` 得到相同结果。 */
  text: string;
}

/** 一个可单独验证的行为场景；编号按文档位置生成，输入变化后可能改变。 */
export interface AcceptanceScenario {
  /** `Rn.Sm`：第 n 个 Requirement 的第 m 个 Scenario，均从 1 起。 */
  id: string;
  requirement: string;
  name: string;
  steps: ScenarioStep[];
}

export type ScenarioIssueKind =
  | "requirement_without_scenario"
  | "scenario_missing_step"
  | "scenario_orphan"
  | "name_empty"
  | "name_duplicate"
  | "heading_malformed";

/** 结构错误：message 指明所在的 Requirement 或 Scenario。 */
export interface ScenarioIssue {
  kind: ScenarioIssueKind;
  message: string;
}

export interface ScenarioState {
  scenarios: AcceptanceScenario[];
  issues: ScenarioIssue[];
}

/** `task ready` 拒绝消息与写法指引共用的格式示例。 */
export const SCENARIO_FORMAT_EXAMPLE = [
  "### Requirement: 名称",
  "一句话说明必须具备的行为。",
  "",
  "#### Scenario: 名称",
  "- GIVEN 前置条件（可选）",
  "- WHEN 触发动作",
  "- THEN 期望结果",
  "- AND 补充结果（可选）",
].join("\n");

interface ScenarioNode {
  line: number;
  name: string;
  /** 固定前缀且名称非空；否则只作容器，吸收后续步骤，不再重复报错。 */
  wellFormed: boolean;
  steps: ScenarioStep[];
}

interface RequirementNode {
  line: number;
  name: string;
  wellFormed: boolean;
  scenarios: ScenarioNode[];
}

const STEP_PATTERN = /^[-*+][ \t]+(?:\*\*(GIVEN|WHEN|THEN|AND)\*\*|(GIVEN|WHEN|THEN|AND))[ \t]+(\S.*)$/;

/**
 * 解析需求部分「完成条件」里的行为场景。
 *
 * - 区段：固定标题 `## 完成条件`，到下一个一级或二级标题为止；围栏代码块内的内容不解析。
 * - `### Requirement: 名称` 下放 `#### Scenario: 名称`；步骤是顶格列表项，关键字 GIVEN／WHEN／THEN／AND 大写，
 *   加粗与否等价；每个 Scenario 至少一条 WHEN 和一条 THEN。
 * - 区段内的普通文字和列表不解析、不报错；没有任何场景标题时场景数为 0。
 * - 写错的标题（全角冒号、小写关键字、层级不对、名称为空）各报一条结构错误，并仍作为容器吸收其下内容，
 *   避免一处笔误连带报出多条。
 *
 * 核心只核对结构，不区分 MUST／SHOULD／MAY，也不判断场景内容是否合理。
 */
export function scenarioStateOf(taskMarkdown: string): ScenarioState {
  const { scenarios, issues } = parseScenarios(taskMarkdown);
  return { scenarios, issues };
}

function parseScenarios(taskMarkdown: string) {
  const found: Array<ScenarioIssue & { line: number }> = [];
  const requirements: RequirementNode[] = [];
  let inSection = false;
  // 游标放在对象里：标题处理函数改写它，循环体按声明类型读取。
  const cursor: { requirement: RequirementNode | null; scenario: ScenarioNode | null } = { requirement: null, scenario: null };
  const malformed = (line: number, heading: string, expected: string): void => {
    found.push({ line, kind: "heading_malformed", message: `标题「${heading}」不符合固定写法，应为「${expected}」（半角冒号加一个空格，关键字首字母大写）` });
  };
  const openRequirement = (line: number, name: string, wellFormed: boolean): void => {
    cursor.requirement = { line, name, wellFormed, scenarios: [] };
    requirements.push(cursor.requirement);
    cursor.scenario = null;
  };
  const openScenario = (line: number, name: string, wellFormed: boolean): void => {
    cursor.scenario = { line, name, wellFormed, steps: [] };
    if (cursor.requirement !== null) cursor.requirement.scenarios.push(cursor.scenario);
  };
  for (const [index, line] of linesOutsideFences(taskMarkdown.split(/\r?\n/))) {
    if (!inSection) {
      if (line.trimEnd() === ACCEPTANCE_HEADING) inSection = true;
      continue;
    }
    if (/^#{1,2}\s/.test(line)) break;
    const heading = /^(#{3,4})(?!#)(\s*)(.*)$/.exec(line);
    if (heading !== null) {
      const level = (heading[1] ?? "").length;
      const spaced = (heading[2] ?? "") !== "";
      const text = (heading[3] ?? "").trim();
      const shown = line.trim();
      const keyword = /^(requirement|scenario)\b/i.exec(text)?.[1]?.toLowerCase();
      if (!spaced && !keyword) continue;
      if (keyword) {
        const requirement = keyword === "requirement";
        const prefix = requirement ? REQUIREMENT_PREFIX : SCENARIO_PREFIX;
        const open = requirement ? openRequirement : openScenario;
        const owner = cursor.requirement;
        const empty = text === prefix.trimEnd();
        if (level !== (requirement ? 3 : 4) || !spaced || (!empty && !text.startsWith(prefix))) {
          malformed(index, shown, `${requirement ? "###" : "####"} ${prefix}名称`);
          open(index, text, false);
          continue;
        }
        if (empty) {
          const where = !requirement && owner ? `（Requirement「${owner.name}」）` : "";
          found.push({ line: index, kind: "name_empty", message: `${requirement ? "Requirement" : "Scenario"} 名称为空：「${shown}」${where}` });
          open(index, "", false);
          continue;
        }
        const name = text.slice(prefix.length).trim();
        const orphan = !requirement && owner === null;
        if (orphan) found.push({ line: index, kind: "scenario_orphan", message: `Scenario「${name}」不在任何 Requirement 之下；先写「### ${REQUIREMENT_PREFIX}名称」` });
        open(index, name, !orphan);
        continue;
      }
      // 其他三级标题结束当前 Requirement；其他四级标题只结束当前 Scenario。
      if (level === 3) cursor.requirement = null;
      cursor.scenario = null;
      continue;
    }
    if (cursor.scenario === null) continue;
    const step = STEP_PATTERN.exec(line);
    if (step === null) continue;
    cursor.scenario.steps.push({
      keyword: (step[1] ?? step[2]) as ScenarioStepKeyword,
      text: (step[3] ?? "").trim(),
    });
  }

  const scenarios: AcceptanceScenario[] = [];
  let validScenarioCount = 0;
  const requirementNames = new Set<string>();
  let requirementNo = 0;
  for (const node of requirements) {
    if (!node.wellFormed) continue;
    requirementNo += 1;
    const duplicateRequirement = requirementNames.has(node.name);
    if (duplicateRequirement) {
      found.push({ line: node.line, kind: "name_duplicate", message: `Requirement 名称重复：「${node.name}」` });
    }
    requirementNames.add(node.name);
    if (node.scenarios.length === 0) {
      found.push({ line: node.line, kind: "requirement_without_scenario", message: `Requirement「${node.name}」没有 Scenario` });
    }
    const scenarioNames = new Set<string>();
    let scenarioNo = 0;
    for (const child of node.scenarios) {
      if (!child.wellFormed) continue;
      scenarioNo += 1;
      const duplicateScenario = scenarioNames.has(child.name);
      if (duplicateScenario) {
        found.push({ line: child.line, kind: "name_duplicate", message: `Scenario 名称重复：「${child.name}」（Requirement「${node.name}」）` });
      }
      scenarioNames.add(child.name);
      const missing = (["WHEN", "THEN"] as const).filter((keyword) => !child.steps.some((item) => item.keyword === keyword));
      if (missing.length > 0) {
        found.push({
          line: child.line,
          kind: "scenario_missing_step",
          message: `Scenario「${child.name}」（Requirement「${node.name}」）缺少 ${missing.join(" 与 ")}`,
        });
      }
      const scenario = { id: `R${requirementNo}.S${scenarioNo}`, requirement: node.name, name: child.name, steps: child.steps };
      scenarios.push(scenario);
      if (!duplicateRequirement && !duplicateScenario && missing.length === 0) validScenarioCount++;
    }
  }
  // 结构错误按文档顺序给出；同一行的多条保持发现顺序。
  const issues = found
    .sort((a, b) => a.line - b.line)
    .map(({ kind, message }) => ({ kind, message }));
  return { scenarios, issues, validScenarioCount };
}

/** 只读提示。空区段也需要继续讨论，但不参与 task ready 的校验。 */
export function draftReadinessOf(requirement: string, verification: TaskFrontmatter["verification"]) {
  const lines = requirement.split(/\r?\n/);
  const sections = levelTwoSections(lines);
  const hasBody = (title: string) => {
    const section = sections.find((heading) => lines[heading.line]?.trimEnd() === title);
    return section !== undefined && lines.slice(section.line + 1, section.end).some((line) => line.trim() !== "");
  };
  const clarify = clarifyStateOf(requirement);
  const scenarios = parseScenarios(requirement);
  const reasons = [
    ...(hasBody("## 目标与范围") ? [] : ["缺少目标与范围"]),
    ...(hasBody(ACCEPTANCE_HEADING) ? [] : ["缺少完成条件"]),
    ...(clarify.blocking ? [`还有 ${clarify.blocking} 项 [blocking]`] : []),
    ...(scenarios.issues.length ? ["场景写法有问题"] : []),
    ...(verification === "independent" && scenarios.validScenarioCount === 0 ? ["独立审查缺少合法场景"] : []),
  ];
  return { reasons, clarify, scenarios };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 扫描需求正文（不含「相关资料」）中提到的受保护路径，供 ready／start 给出非阻断提醒。 */
export function mentionedProtectedPaths(requirement: string, protectedPrompts: readonly string[] = []): string[] {
  const lines = requirement.split(/\r?\n/);
  const refs = levelTwoSections(lines).find((heading) => lines[heading.line]?.trimEnd() === REFERENCES_HEADING);
  const body = (refs ? [...lines.slice(0, refs.line), ...lines.slice(refs.end)] : lines).join("\n");
  const standardsPattern = new RegExp(`(?<![A-Za-z0-9_./-])${escapeRegExp(`${STANDARDS_DIR}/`)}[^\\s\`'"）)】>，、。；;：:]*`, "gi");
  const standardHits = [...body.matchAll(standardsPattern)].map((match) => match[0].replace(/[.,;:!?)\]}>]+$/, ""));
  const exactTargets = [...new Set([WORKFLOW_CONFIG_PATH, CONFIG_PATH, ...protectedPrompts]
    .map((path) => path.replace(/^\.\//, ""))
    .filter(Boolean))];
  const exactHits = exactTargets.filter((target) =>
    new RegExp(`(?<![A-Za-z0-9_./-])${escapeRegExp(target)}(?![A-Za-z0-9_./-])`, "i").test(body));
  const seen = new Set<string>();
  return [...standardHits, ...exactHits]
    .filter((hit) => {
      const key = hit.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort();
}
