import assert from "node:assert/strict";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadStandards, savePitfall } from "../dist/application/project-config.js";
import { PITFALLS_PATH, pitfallScope, pitfallsForStage, recordPitfall } from "../dist/domain/pitfalls.js";
import { parseStandard, standardsForStage } from "../dist/domain/standards.js";
import { knit, project } from "./helpers/cli.mjs";

test("挑出适用某个环节的规范", (t) => {
  const root = project(t);
  const dir = join(root, ".knit/standards");
  mkdirSync(join(dir, "sub"), { recursive: true });
  writeFileSync(join(dir, "a.md"), "---\ntitle: 甲\nstages: [implement, review]\n---\n\n## 范围\n\n- 甲的正文\n");
  writeFileSync(join(dir, "b.md"), "---\ntitle: 乙\nstages: [deliver]\n---\n\n乙的正文\n");
  writeFileSync(join(dir, "sub/c.md"), "---\ntitle: 丙\nstages: [implement]\n---\n丙的正文\n");
  writeFileSync(join(dir, "notes.txt"), "不是规范\n");

  const standards = loadStandards(root);
  const builtin = loadStandards(project(t));
  assert.deepEqual(
    builtin.map(({ path }) => path),
    ["delivery", "discussion", "engineering", "task-splitting", "task-writing"].map((name) => `knit:standards/${name}.md`),
  );
  assert.deepEqual(standards.slice(0, builtin.length), builtin);
  assert.deepEqual(
    standards.slice(builtin.length).map((standard) => standard.path),
    [".knit/standards/a.md", ".knit/standards/b.md", ".knit/standards/sub/c.md"],
  );
  assert.deepEqual(standardsForStage(standards, "implement"), [
    { path: ".knit/standards/a.md", title: "甲", stages: ["implement", "review"], body: "## 范围\n\n- 甲的正文", problems: [] },
    { path: ".knit/standards/sub/c.md", title: "丙", stages: ["implement"], body: "丙的正文", problems: [] },
  ]);
  assert.deepEqual(standardsForStage(standards, "implement", new Set(["knit:standards/engineering.md"])), [
    builtin.find(({ path }) => path === "knit:standards/engineering.md"),
    { path: ".knit/standards/a.md", title: "甲", stages: ["implement", "review"], body: "## 范围\n\n- 甲的正文", problems: [] },
    { path: ".knit/standards/sub/c.md", title: "丙", stages: ["implement"], body: "丙的正文", problems: [] },
  ]);
  assert.deepEqual(
    standardsForStage(standards, "discuss"),
    builtin.filter(({ stages }) => stages?.includes("discuss")),
  );
});

test("内置规范通过目录自动发现并按路径排序，忽略非 Markdown 文件", (t) => {
  const root = project(t);
  const builtinDir = join(project(t), "builtin-standards");
  mkdirSync(join(builtinDir, "nested"), { recursive: true });
  writeFileSync(join(builtinDir, "z.md"), "---\ntitle: 末项\nstages: [review]\n---\n末项正文\n");
  writeFileSync(join(builtinDir, "a.md"), "---\ntitle: 首项\nstages: [implement]\n---\n首项正文\n");
  writeFileSync(join(builtinDir, "nested/b.md"), "---\ntitle: 嵌套项\nstages: [implement, review]\n---\n嵌套正文\n");
  writeFileSync(join(builtinDir, "ignore.txt"), "非规范文件\n");

  const loaded = loadStandards(root, builtinDir);
  assert.deepEqual(loaded.map(({ path, title, stages }) => [path, title, stages]), [
    ["knit:standards/a.md", "首项", ["implement"]],
    ["knit:standards/nested/b.md", "嵌套项", ["implement", "review"]],
    ["knit:standards/z.md", "末项", ["review"]],
  ]);
  assert.deepEqual(standardsForStage(loaded, "implement").map(({ path }) => path), [
    "knit:standards/a.md",
    "knit:standards/nested/b.md",
  ]);
  assert.deepEqual(loadStandards(root, join(root, "missing-builtin")), []);
});

test("未声明环节和显式空列表都只在点名时选取", () => {
  const standards = [
    parseStandard(".knit/standards/plain.md", "# 没有声明\n\n正文\n"),
    parseStandard(".knit/standards/untitled.md", "---\n---\n\n正文\n"),
    parseStandard(".knit/standards/empty.md", "---\ntitle: 空的\nstages: []\n---\n\n正文\n"),
  ];
  assert.deepEqual(standards.map((standard) => standard.stages), [null, null, []]);
  for (const standard of standards) {
    assert.deepEqual(standard.problems, []);
    assert.deepEqual(standardsForStage(standards, "implement", new Set([standard.path])), [standard]);
  }
  for (const stage of ["discuss", "implement", "review", "deliver"]) {
    assert.deepEqual(standardsForStage(standards, stage), []);
  }
  assert.deepEqual(
    standards.map((standard) => standard.title),
    ["plain", "untitled", "空的"],
  );
  assert.equal(standards[0].body, "# 没有声明\n\n正文");
  assert.equal(standards[1].body, "正文");
});

test("清单保留手写内容、围栏和换行，空分区及未选分区不注入", () => {
  const lines = ["---", "title: 清单", "---", "", "## 通用", "", "### 路径", "", "~~~md", "## deliver", "~~~", "", "## review, implement", "", "### 复验", "", "现有记录", "", "## deliver", "", "### 交付", "", "交付记录", "", "## discuss", ""];
  const original = lines.join("\r\n");
  const supplemented = recordPitfall(original, "implement, review", "复验", "跑两轮");
  assert.equal(supplemented, original.replace("现有记录", "现有记录\r\n\r\n跑两轮"));
  assert.equal(recordPitfall(supplemented, "implement", "复验", "跑两轮"), supplemented);
  assert.equal(recordPitfall(original, "discuss", "路径", "补充"), original.replace("~~~\r\n\r\n## review", "~~~\r\n\r\n补充\r\n\r\n## review"));
  const parsed = parseStandard(PITFALLS_PATH, supplemented);
  assert.equal(pitfallsForStage(parsed.body, "discuss"), "## 通用\n\n### 路径\n\n~~~md\n## deliver\n~~~");
  const empty = parseStandard(PITFALLS_PATH, "## review\n\n## deliver\n交付记录");
  assert.deepEqual(standardsForStage([empty], "review", new Set([PITFALLS_PATH])), []);
  assert.throws(() => recordPitfall(original, "discuss", "条目", "```\n## 示例"), /围栏要闭合/);
});

test("声明写坏的规范不挑并说明问题", () => {
  const broken = parseStandard(".knit/standards/broken.md", "---\ntitle: [没有收尾\nstages: [implement]\n---\n\n正文\n");
  assert.equal(broken.stages, null);
  assert.match(broken.problems.join("\n"), /不是合法的 YAML/);
  assert.equal(broken.title, "broken");

  const scalar = parseStandard(".knit/standards/scalar.md", "---\ntitle: 写成了一个词\nstages: implement\n---\n\n正文\n");
  assert.equal(scalar.stages, null);
  assert.deepEqual(scalar.problems, ["字段 stages 的值不对：要写环节 id 的列表，例如 [implement, review]"]);
  assert.equal(scalar.title, "写成了一个词");
  assert.equal(scalar.body, "---\ntitle: 写成了一个词\nstages: implement\n---\n\n正文");

  const open = parseStandard(".knit/standards/open.md", "---\ntitle: 没有结束\nstages: [implement]\n\n正文\n");
  assert.equal(open.stages, null);
  assert.match(open.problems.join("\n"), /没有结束/);

  assert.deepEqual(standardsForStage([broken, scalar, open], "implement", new Set([broken.path, scalar.path, open.path])), []);
  const typo = parseStandard("custom.md", '---\ntitle: "  标题  "\nstage: [implement]\n---\n正文');
  assert.equal(typo.title, "标题");
  assert.deepEqual(typo.problems, ["多了字段 stage"]);
  const aliases = (n) => parseStandard("alias.md", `---\ntitle: &s review\nstages: [${Array(n).fill("*s").join(", ")}]\n---\n正文`);
  assert.deepEqual(aliases(99).problems, []);
  assert.match(aliases(100).problems.join("\n"), /YAML.*alias count/i);
});

test("首次记录按普通目录权限创建，拒绝无效分区和缺少闭合行的清单", (t) => {
  const root = project(t);
  savePitfall(root, "通用", "条目", "正文");
  assert.equal(statSync(join(root, ".knit/standards")).mode & 0o777, 0o777 & ~process.umask());
  for (const scope of ["", "  ", "通用, implement", "implement、通用"]) {
    assert.equal(pitfallScope(scope), null);
    assert.throws(() => recordPitfall("", scope, "条目", "正文"), /分区/);
  }
  assert.equal(pitfallsForStage("## 通用, implement\n坏分区\n## review\n有效", "implement"), "");
  assert.throws(() => recordPitfall("---\ntitle: 清单\n## 通用", "通用", "条目", "正文"), /没有结束/);
});

/** 和 workflow-cli.test.mjs 里的示例流程相同：implement、review 两个环节。 */
const SAMPLE_WORKFLOW_YAML = `version: 1
workflows: {feature: {stages: [implement, review]}}
stages:
  implement:
    name: 实现
    prompt: .knit/agents/implement.md
    tools: [read, write, exec]
  review:
    name: 审查
    prompt: .knit/agents/review.md
    tools: [read, write, exec]
    report:
      verdict: [pass, changes_requested, blocked]
    onVerdict:
      changes_requested: implement
      blocked: review
`;

const builtin = [
  "delivery.md  交付规范  deliver",
  "discussion.md  讨论规范  discuss",
  "engineering.md  工程规范  按需引用",
  "task-splitting.md  任务拆分规范  discuss",
  "task-writing.md  任务编写规范  discuss",
].map((row) => {
  const name = row.split(" ")[0];
  const source = readFileSync(new URL(`../assets/standards/${name}`, import.meta.url), "utf8");
  const bytes = Buffer.byteLength(parseStandard(name, source).body);
  return `knit:standards/${row}  ${bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`}\n`;
}).join("");

/** 建一个带流程的临时项目，`standards` 是文件名到内容的对照。 */
function projectWith(t, standards) {
  const dir = project(t);
  writeFileSync(join(dir, ".knit/workflow.yaml"), SAMPLE_WORKFLOW_YAML);
  mkdirSync(join(dir, ".knit/standards"));
  Object.entries(standards).forEach((entry) => writeFileSync(join(dir, ".knit/standards", entry[0]), entry[1]));
  return dir;
}

test("standards list：列出规范和各自适用的环节", (t) => {
  const dir = projectWith(t, {
    "edge.md": "字".repeat(341),
    "kilobyte.md": "字".repeat(341) + "a",
    "rounded.md": "字".repeat(500),
    "development.md": "---\ntitle: 开发规范\nstages: [implement, review]\n---\n\n正文\n",
    "delivery.md": "---\ntitle: 交付规范\nstages: [deliver]\n---\n\n正文\n",
  });
  assert.deepEqual(knit(dir, "standards", "list"), {
    code: 0,
    stdout: builtin + ".knit/standards/delivery.md  交付规范  deliver  6 B\n" +
      ".knit/standards/development.md  开发规范  implement, review  6 B\n" +
      ".knit/standards/edge.md  edge  没有声明适用的环节，仅在点名时注入  1023 B\n" +
      ".knit/standards/kilobyte.md  kilobyte  没有声明适用的环节，仅在点名时注入  1.0 KB\n" +
      ".knit/standards/rounded.md  rounded  没有声明适用的环节，仅在点名时注入  1.5 KB\n",
    stderr: "",
  });
  assert.deepEqual(knit(projectWith(t, {}), "standards", "list"), { code: 0, stdout: builtin, stderr: "" });
});

test("standards list：区分按需引用、未声明环节和开头声明错误", (t) => {
  const dir = projectWith(t, {
    "domain.md": "---\ntitle: 业务规范\nstages: []\n---\n正文\n",
    "missing.md": "---\ntitle: 仅有标题\n---\n正文\n",
    "plain.md": "# 没有声明\n\n正文\n",
    "scalar.md": "---\ntitle: 写成了一个词\nstages: implement\n---\n\n正文\n",
    "yaml.md": "---\ntitle: [未闭合\n---\n",
  });
  const listed = knit(dir, "standards", "list");
  assert.equal(listed.code, 0, listed.stderr);
  assert.equal(listed.stderr, "");
  const [known, invalidYaml] = listed.stdout.split(".knit/standards/yaml.md  yaml  ");
  assert.equal(known, builtin +
    ".knit/standards/domain.md  业务规范  按需引用  6 B\n" +
    ".knit/standards/missing.md  仅有标题  没有声明适用的环节，仅在点名时注入  6 B\n" +
    ".knit/standards/plain.md  plain  没有声明适用的环节，仅在点名时注入  22 B\n" +
    ".knit/standards/scalar.md  写成了一个词  开头声明有问题，不会注入：" +
    "字段 stages 的值不对：要写环节 id 的列表，例如 [implement, review]  59 B\n");
  assert.match(invalidYaml, /^开头声明有问题，不会注入：开头声明不是合法的 YAML：/);
});

test("standards list：标出流程里没有的环节", (t) => {
  const dir = projectWith(t, { "mixed.md": "---\ntitle: 混着写\nstages: [implement, check, discuss]\n---\n\n正文\n" });
  assert.deepEqual(knit(dir, "standards", "list"), {
    code: 0,
    stdout: builtin + ".knit/standards/mixed.md  混着写  implement, check, discuss（流程里没有的环节：check）  6 B\n",
    stderr: "",
  });

  const { standards } = JSON.parse(knit(dir, "standards", "list", "--json").stdout);
  assert.ok(standards.some((standard) => standard.builtin));
  assert.deepEqual(standards.find((standard) => standard.title === "混着写"), {
    path: ".knit/standards/mixed.md", title: "混着写", builtin: false, stages: ["implement", "check", "discuss"],
    unknownStages: ["check"], bytes: 6, problems: [], status: "implement, check, discuss（流程里没有的环节：check）",
  });
  const missing = project(t);
  mkdirSync(join(missing, ".knit/standards"));
  writeFileSync(join(missing, ".knit/standards/a.md"), "---\ntitle: 甲\nstages: [implement]\n---\n");
  const result = knit(missing, "standards", "list");
  assert.equal(result.code, 1);
  assert.equal(result.stdout, "");
  assert.deepEqual(knit(missing, "standards", "list", "--json"), result);
  assert.match(result.stderr, /knit init/);
});

test("从空清单写入、补充适用条目，按当前流程分区查看", (t) => {
  const dir = projectWith(t, {});
  const workflow = join(dir, ".knit/workflow.yaml");
  writeFileSync(workflow, readFileSync(workflow, "utf8").replaceAll("review", "audit"));
  const file = join(dir, ".knit/standards/pitfalls.md");
  const record = (section, title, body) => knit(dir, "standards", "record", "--section", section, "--title", title, "--body", body);
  const show = (stage) => knit(dir, "standards", "pitfalls", stage);
  assert.equal(show("implement").stdout, "没有适用的避坑条目\n");
  assert.equal(record("通用", "查证", "所有环节先核实").code, 0);
  assert.equal(statSync(file).mode & 0o777, 0o644);
  savePitfall(dir, "implement, audit", "运行夹具", "先执行夹具");
  assert.equal(statSync(file).mode & 0o777, 0o644);
  savePitfall(dir, "deliver", "交付", "交付时核对提交");
  savePitfall(dir, "audit", "运行夹具", "再检查输出");
  const saved = readFileSync(file, "utf8");
  savePitfall(dir, "audit", "运行夹具", "再检查输出");
  for (const section of ["", "implement,"]) {
    const invalid = record(section, "无效", "空分区");
    assert.equal(invalid.code, 1);
    assert.match(invalid.stderr, /分区要写.*环节 id 都不能为空/);
  }
  assert.equal(record("review", "无效", "错误分区").code, 1);
  assert.equal(readFileSync(file, "utf8"), saved);
  assert.equal(saved.match(/### 运行夹具/g).length, 1);
  const audit = show("audit");
  assert.equal(audit.code, 0, audit.stderr);
  assert.equal(audit.stdout, "## 通用\n\n### 查证\n\n所有环节先核实\n\n## implement, audit\n\n### 运行夹具\n\n先执行夹具\n\n再检查输出\n");
  const checklist = loadStandards(dir).filter((standard) => standard.path === PITFALLS_PATH);
  assert.equal(`${standardsForStage(checklist, "implement")[0].body}\n`, audit.stdout);
  assert.equal(show("review").code, 1);
  assert.doesNotMatch(standardsForStage(checklist, "deliver")[0].body, /运行夹具/);
  assert.match(knit(dir, "standards", "list").stdout, /分区：通用 \/ implement, audit \/ deliver/);
  writeFileSync(file, "---\ntitle: 避坑清单\n## 通用");
  const broken = show("audit");
  assert.equal(broken.code, 1);
  assert.match(broken.stderr, /pitfalls\.md：开头声明没有结束/);
});
