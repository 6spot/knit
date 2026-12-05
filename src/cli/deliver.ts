import { join } from "node:path";
import { Option, type Command } from "commander";
import { deliverTask, type DeliveryOptions, type DeliveryPreview, type DeliveryResult } from "../application/delivery.js";
import { shellQuote } from "../infrastructure/process.js";
import { fail, integrationLines, knitRoot, parentClosureHint, taskLabel } from "./shared.js";

const indented = (text: string) => text.split("\n").map((line) => (line === "" ? "" : `  ${line}`));

function fileLines(taskDir: string, commit: DeliveryPreview["commit"]): string[] {
  if (commit === null) return ["提交: 这个项目不在 Git 仓库里，只归档，不提交"];
  const files = [
    ...commit.files.map((file) => {
      const marks = [
        ...(file.reviewed ? ["审查改过"] : []),
        ...(file.changedAfterReview ? ["审查通过之后又改过"] : []),
      ];
      return `  ${file.path}${marks.length === 0 ? "" : `（${marks.join("，")}）`}`;
    }),
    ...(commit.taskDir ? [`  ${taskDir}/（整个目录，移到归档的位置）`] : []),
  ];
  return files.length === 0 ? ["提交的文件: 没有，不会提交"] : ["提交的文件:", ...files];
}

function listedPaths(paths: readonly string[]): string {
  return paths.slice(0, 10).join("、") + (paths.length > 10 ? ` 等共 ${paths.length} 处` : "");
}

function hintLines(preview: DeliveryPreview): string[] {
  const unchanged = preview.commit?.unchanged ?? [];
  const others = preview.commit?.others ?? [];
  const risks = preview.commit?.mergeRisks;
  const changed = preview.commit?.files.filter((file) => file.changedAfterReview).length ?? 0;
  const hints = [
    ...(preview.commit?.gateNotice ? [preview.commit.gateNotice.replaceAll("\n", "\n    ")] : []),
    ...(changed > 0 ? [`有 ${changed} 个文件在审查通过之后又改过（上面标出来的），这些改动审查没有看过`] : []),
    ...(unchanged.length > 0
      ? [`记录里有 ${unchanged.length} 个路径现在没有改动，不会被提交：${unchanged.join("、")}`]
      : []),
    ...(others.length ? [`工作区里还有不属于这个任务的改动，不会被提交：${listedPaths(others)}`] : []),
    ...(risks?.dirty.length ? [`主检出有未提交改动，可能挡住交付后的自动合并：${listedPaths(risks.dirty)}`] : []),
    ...(risks?.overlap.length ? [`主分支与本任务都修改了以下路径，自动合并可能冲突：${listedPaths(risks.overlap)}`] : []),
    ...(preview.openChildren.length > 0
      ? [`子任务还没有结束：${preview.openChildren.map((child) => `${child.title}（${child.id}，${child.status}）`).join("、")}`]
      : []),
  ];
  return hints.length === 0 ? [] : ["提示:", ...hints.map((hint) => `  - ${hint}`)];
}

export function registerDeliverCommand(program: Command): void {
  program
    .command("deliver <id>")
    .description("交付一个完成的任务：归档；项目在 Git 仓库里时再提交一次")
    .option("--preview", "只列出会做什么，什么都不改")
    .option("--authorization <说明>", "用户同意交付的依据或原话（例如选项确认）")
    .addOption(new Option("--message <文案>", "提交文案").conflicts("messageFile"))
    .option("--message-file <文件>", "从文件读取提交文案")
    .option("--dir <目录>", "项目目录", process.cwd())
    .action((id: string, options: DeliveryOptions & { dir: string }) => {
      const root = knitRoot(options.dir);
      if (root === null) return;
      const result = deliverTask(root, id, options);
      if (result.kind === "refused") return fail(result.problems);
      if (result.kind === "rolledBack") {
        if (result.rollbackProblems.length) return fail([result.error.trimEnd(), "交付撤回未完成", ...result.rollbackProblems]);
        if (result.reason === "move") return fail([
          result.error,
          `移动任务目录失败，交付已经撤回：任务目录仍在原位置 ${result.taskDir}，状态是 done`,
        ]);
        return fail([result.error.trimEnd(), `Git 没有接受这次提交，交付已经撤回：任务目录在 ${result.taskDir}，状态是 done`]);
      }
      const lines = result.kind === "preview" ? previewLines(id, result) : deliveredLines(root, id, result);
      process.stdout.write(`${lines.join("\n")}\n`);
    });
}

function deliveredLines(root: string, id: string, result: Extract<DeliveryResult, { kind: "delivered" }>): string[] {
  const { worktree, commit, integration, cleanup } = result;
  return [
    `已交付 ${taskLabel(result.title, id)}`,
    `归档: ${worktree === null ? result.archiveDir : join(result.archiveRoot, result.archiveDir)}`,
    `提交: ${commit === null ? "这个项目不在 Git 仓库里，没有提交" : commit.kind === "nothing" ? "没有要提交的文件" : commit.summary}`,
    ...(result.projectBranch ? [`交付分支: ${result.projectBranch}`] : []),
    ...(worktree === null ? [] : [
      `Worktree: ${worktree.path}（${worktree.branch}）`,
      ...(commit?.kind === "committed" && integration === null ? [
        "这个提交还没有合并进主检出的分支",
        `在主检出运行 git merge --no-edit ${shellQuote(worktree.branch)} && git worktree remove ${shellQuote(worktree.path)} && git branch -d ${shellQuote(worktree.branch)}`,
      ] : []),
    ]),
    ...(commit?.kind === "committed" && commit.extra.length + commit.missing.length > 0
      ? [
          "注意：提交里的文件和预期的不一样，提交保留",
          ...(commit.extra.length > 0 ? [`  多了: ${commit.extra.join("、")}`] : []),
          ...(commit.missing.length > 0 ? [`  少了: ${commit.missing.join("、")}`] : []),
        ]
      : []),
    ...(integration === null ? [] : integrationLines(root, integration)),
    ...cleanup.warnings.map((reason) => `运行目录清理告警：${reason}`),
    ...(cleanup.removed ? [`已清理超期运行目录：${cleanup.removed} 个（保留 ${cleanup.retainDays} 天）`] : []),
    ...parentClosureHint(result.parent),
  ];
}

function previewLines(id: string, result: Extract<DeliveryResult, { kind: "preview" }>): string[] {
  const { preview, message, mergeBranch } = result;
  return [
    `任务: ${taskLabel(result.title, id)}`,
    `归档: ${result.taskDir} → ${preview.worktree === null ? preview.archiveDir : join(preview.archiveRoot, preview.archiveDir)}`,
    ...(result.projectBranch ? [`交付分支: ${result.projectBranch}`] : []),
    ...(preview.worktree === null ? [] : [
      `Worktree: ${preview.worktree.path}（${preview.worktree.branch}）`,
      ...(mergeBranch === null
        ? ["提交在任务分支上，不会合并进主检出的分支"]
        : [
            `提交在任务分支上；交付之后会合并进主检出的分支 ${mergeBranch}`,
            `合并成功之后删除 Worktree: ${preview.worktree.path}`,
            `删除分支: ${preview.worktree.branch}`,
          ]),
    ]),
    ...fileLines(result.taskDir, preview.commit),
    ...hintLines(preview),
    "结果:",
    ...indented(result.result ?? ""),
    ...(preview.commit === null
      ? []
      : message === undefined
        ? ["提交文案: 没有给；交付时加 --message <文案> 或 --message-file <文件>"]
        : ["提交文案:", ...indented(message)]),
  ];
}
