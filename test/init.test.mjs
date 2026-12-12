import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { CORE_TEMPLATES, initGuidance, initProject } from "../dist/application/init.js";
import { loadConfig, loadStandards } from "../dist/application/project-config.js";
import { createTask, scanTasks } from "../dist/application/task-store.js";
import { upgradeProject } from "../dist/application/upgrade.js";
import { HOST_SPECS } from "../dist/contracts/host.js";
import { sha256Text } from "../dist/contracts/primitives.js";
import { parseTaskDocument } from "../dist/domain/task.js";
import { parseWorkflow } from "../dist/domain/workflow.js";
import { knit, project } from "./helpers/cli.mjs";
import { gitProject } from "./helpers/git.mjs";
import { writeArchiveHistory } from "./helpers/run.mjs";

const hostGuide = "请按客户端运行 knit init --pi / knit init --agy / knit init --qoder / knit init --workbuddy 安装主会话桥接。Pi、Antigravity 可运行 knit workflow validate --env 检查派发环境；Qoder、WorkBuddy 使用宿主自身工具与原生子 Agent。";
const targets = CORE_TEMPLATES.map((item) => item.target);
const draft = { title: "试一下", slug: "task", priority: "P2", verification: "self", parent: null, dependsOn: [] };
const template = (name) => readFileSync(new URL(`../assets/templates/${name}`, import.meta.url), "utf8");
const listed = (title, paths) => [title, ...paths.map((path) => `  ${path}`)];
/** `.knit/tasks/` 下进行中的任务的 task.md，相对项目根。 */
const taskFiles = (dir) =>
  readdirSync(join(dir, ".knit", "tasks"))
    .filter((name) => name !== "archive")
    .map((name) => `.knit/tasks/${name}/task.md`);

/** 一个空的临时目录，不在 Git 仓库里。 */
function emptyDir(t) {
  const dir = mkdtempSync(join(tmpdir(), "knit-next-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("每个宿主都有可安装的模板，init 帮助列出对应选项", (t) => {
  const help = knit(emptyDir(t), "init", "--help");
  assert.equal(help.code, 0, help.stderr);
  const options = new Map([...help.stdout.matchAll(/^  --([\w-]+) +([^\n]+)$/gm)].map((match) => [match[1], match[2]]));
  for (const host of HOST_SPECS) {
    assert.equal(options.get(host.id), host.optionDescription);
    for (const path of host.templates) assert.ok(statSync(new URL(`../assets/templates/${path}`, import.meta.url)).isFile(), path);
  }
});

test("在空目录里初始化", (t) => {
  const dir = emptyDir(t);
  const result = knit(dir, "init");
  assert.equal(result.code, 0, result.stderr);
  for (const role of ["implement", "review", "repro", "investigate"]) {
    assert.equal(readFileSync(join(dir, ".knit/agents", role + ".md"), "utf8"), template("agents/" + role + ".md"));
  }
  const validation = knit(dir, "workflow", "validate");
  assert.equal(validation.code, 0, validation.stderr);
  const shown = knit(dir, "workflow", "show").stdout;
  assert.match(shown, /feature（功能开发） \[默认\].*讨论 → 实现 → 审查 → 收尾/);
  assert.match(shown, /bugfix（缺陷修复）.*讨论 → 复现 → 实现 → 审查 → 收尾/);
  assert.match(shown, /investigate（只读调研） worktree=false.*讨论 → 调研 → 收尾/);
  const [taskFile] = taskFiles(dir);
  const task = readFileSync(join(dir, taskFile), "utf8");
  const frontmatter = parseTaskDocument(task).document.frontmatter;
  assert.equal(
    result.stdout,
    `${[
      ...listed("已生成:", targets),
      hostGuide,
      `初始化任务: 完善项目的开发规范（${frontmatter.id}，${taskFile}）`,
    ].join("\n")}\n`,
  );
  assert.deepEqual(readdirSync(dir), [".knit"]);
  for (const item of CORE_TEMPLATES) assert.equal(readFileSync(join(dir, item.target), "utf8"), template(item.template));
  assert.deepEqual(readdirSync(join(dir, ".knit", "standards")), []);
  assert.deepEqual(loadStandards(dir).map(({ path, title, stages }) => [path, title, stages]), [
    ["knit:standards/delivery.md", "交付规范", ["deliver"]],
    ["knit:standards/discussion.md", "讨论规范", ["discuss"]],
    ["knit:standards/engineering.md", "工程规范", []],
    ["knit:standards/task-splitting.md", "任务拆分规范", ["discuss"]],
    ["knit:standards/task-writing.md", "任务编写规范", ["discuss"]],
  ]);
  assert.equal(readdirSync(join(dir, ".knit", "tasks")).length, 1);
  assert.match(taskFile, /^\.knit\/tasks\/\d\d-\d\d-bootstrap-standards\/task\.md$/);
  assert.equal(frontmatter.verification, "self");
  assert.deepEqual(scanTasks(dir).map(({ id, document }) => [id, document.frontmatter.priority, document.frontmatter.status, document.frontmatter.title]),
    [[frontmatter.id, "P1", "draft", "完善项目的开发规范"]]);
  // 开头字段之后空一行，就是模板，一个字不差。
  assert.equal(task.endsWith(`createdAt: ${frontmatter.createdAt}\n---\n\n${template("tasks/bootstrap-standards.md")}`), true);
  assert.equal(existsSync(join(dir, "AGENTS.md")), false);

  assert.deepEqual(parseWorkflow(readFileSync(join(dir, ".knit/workflow.yaml"), "utf8")).validation.issues, []);
  assert.deepEqual(createTask(dir, draft).problems, []);
});

for (const flags of [["--agy"], ["--pi", "--agy"]]) {
  test(`空目录初始化 ${flags.join(" ")}`, (t) => {
    const dir = emptyDir(t);
    const result = knit(dir, "init", ...flags);
    assert.equal(result.code, 0, result.stderr);
    assert.ok(!result.stdout.includes(hostGuide));
    const pi = flags.includes("--pi");
    assert.deepEqual(readdirSync(dir).sort(), pi ? [".agents", ".knit", ".pi"] : [".agents", ".knit"]);
    if (pi) assert.equal(readFileSync(join(dir, ".pi/extensions/knit.ts"), "utf8"), template("pi/extensions/knit.ts"));

    const agents = join(dir, ".agents");
    const paths = readdirSync(agents, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name).slice(agents.length + 1)).sort();
    assert.deepEqual(paths, ["plugins/knit/hooks.json", "plugins/knit/plugin.json", "plugins/knit/rules/AGENTS.md"]);
    for (const path of paths) assert.equal(readFileSync(join(agents, path), "utf8"), template(`agents/${path}`));
    const manifest = JSON.parse(readFileSync(join(agents, "plugins/knit/plugin.json")));
    assert.equal(manifest.name, "knit");
    assert.ok(manifest.version?.trim());
    assert.deepEqual(manifest, JSON.parse(readFileSync(new URL("../.agents/plugins/knit/plugin.json", import.meta.url))));
    const command = (event) => ({ type: "command", command: `knit hook agy ${event}` });
    assert.deepEqual(JSON.parse(readFileSync(join(agents, "plugins/knit/hooks.json"))), { knit: {
      SessionStart: [command("SessionStart")],
      PreInvocation: [command("PreInvocation")],
      PreToolUse: [{ matcher: "run_command", hooks: [command("PreToolUse")] }],
    } });
  });
}

test("桌面端保留已有设置，显式补装时提示接入钩子", (t) => {
  for (const host of ["workbuddy", "qoder"]) {
    const dir = emptyDir(t);
    mkdirSync(join(dir, `.${host}`));
    const target = `.${host}/settings.json`;
    const own = Buffer.from('{ "permissions": {} }\r\n');
    writeFileSync(join(dir, target), own);
    const result = knit(dir, "init", `--${host}`);
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(readFileSync(join(dir, target)), own);
    const lines = result.stdout.trimEnd().split("\n");
    assert.ok(lines.includes(`警告：${target} 保留了已有配置。运行 knit upgrade --${host} 合入缺少的 SessionStart、UserPromptSubmit、PreToolUse 钩子。`));
    assert.ok(lines.includes(hostGuide));
    assert.match(lines.at(-1), /^初始化任务: 完善项目的开发规范/);
    const guidance = (hosts) => initGuidance(dir, hosts, false, initProject(dir, false, hosts).kept).join("\n");
    assert.doesNotMatch(guidance({}), /警告/);
    const settings = JSON.parse(template(target.slice(1)));
    writeFileSync(join(dir, target), JSON.stringify({ hooks: { SessionStart: settings.hooks.SessionStart } }));
    assert.match(guidance({ [host]: true }), /缺少的 UserPromptSubmit、PreToolUse 钩子/);
    writeFileSync(join(dir, target), template(target.slice(1)));
    assert.doesNotMatch(guidance({ [host]: true }), /警告|workflow validate --env/);
  }
});

test("WorkBuddy 可单独或组合安装，强制恢复仅处理启用的桥接", (t) => {
  for (const hosts of [{ workbuddy: true }, { pi: true, agy: true, workbuddy: true }]) {
    const dir = emptyDir(t);
    initProject(dir, false, hosts);
    assert.deepEqual(readdirSync(dir).sort(), hosts.pi ? [".agents", ".knit", ".pi", ".workbuddy"] : [".knit", ".workbuddy"]);
    const settings = ".workbuddy/settings.json";
    const launcher = ".workbuddy/knit-hook.sh";
    assert.equal(readFileSync(join(dir, settings), "utf8"), template(settings.slice(1)));
    writeFileSync(join(dir, launcher), "custom script");
    rmSync(join(dir, settings));
    initProject(dir);
    assert.equal(existsSync(join(dir, settings)), false);
    const restored = initProject(dir, true);
    assert.equal(readFileSync(join(dir, restored.backupDir, launcher), "utf8"), "custom script");
    assert.equal(readFileSync(join(dir, launcher), "utf8"), template(launcher.slice(1)));
    assert.equal(readFileSync(join(dir, settings), "utf8"), template(settings.slice(1)));
  }
  const dir = emptyDir(t);
  mkdirSync(join(dir, ".workbuddy"));
  const settings = join(dir, ".workbuddy/settings.json");
  const ownSettings = JSON.stringify({ permissions: { deny: ["Read(./.workbuddy/knit-hook.sh)"] } });
  writeFileSync(settings, ownSettings);
  initProject(dir, true);
  assert.equal(readFileSync(settings, "utf8"), ownSettings);
  assert.deepEqual(readdirSync(join(dir, ".workbuddy")), ["settings.json"]);
  initProject(dir, true, { workbuddy: true });
  assert.equal(readFileSync(settings, "utf8"), template("workbuddy/settings.json"));

  const launcher = join(dir, ".workbuddy/knit-hook.sh");
  rmSync(launcher);
  initProject(dir, true);
  assert.equal(readFileSync(launcher, "utf8"), template("workbuddy/knit-hook.sh"));
});

test("Qoder 在 Git 项目中单独或组合安装，重复安装保留项目文件", (t) => {
  for (const flags of [["--qoder"], ["--pi", "--agy", "--workbuddy", "--qoder"]]) {
    const root = gitProject(t);
    const installed = knit(root, "init", ...flags);
    assert.equal(installed.code, 0, installed.stderr);
    for (const name of ["qoder/settings.json", "qoder/knit-hook.sh"]) {
      assert.equal(readFileSync(join(root, `.${name}`), "utf8"), template(name));
      writeFileSync(join(root, `.${name}`), "project copy");
    }
    if (flags.length > 1) {
      for (const path of [".pi/extensions/knit.ts", ".agents/plugins/knit/hooks.json", ".workbuddy/knit-hook.sh"]) assert.ok(existsSync(join(root, path)));
    }
    initProject(root, false, { qoder: true });
    for (const name of ["settings.json", "knit-hook.sh"]) assert.equal(readFileSync(join(root, ".qoder", name), "utf8"), "project copy");
    const restored = initProject(root, true);
    for (const name of ["qoder/settings.json", "qoder/knit-hook.sh"]) {
      assert.equal(readFileSync(join(root, restored.backupDir, `.${name}`), "utf8"), "project copy");
      assert.equal(readFileSync(join(root, `.${name}`), "utf8"), template(name));
    }
  }
});

test("Qoder 的 force 只识别本宿主三个事件的启动命令，并备份自定义设置", (t) => {
  const root = gitProject(t);
  mkdirSync(join(root, ".qoder"));
  const settings = join(root, ".qoder/settings.json");
  const launcher = join(root, ".qoder/knit-hook.sh");
  const group = (command) => [{ hooks: [{ type: "command", command }] }];
  const own = JSON.stringify({ permissions: { deny: ["Read(./.qoder/knit-hook.sh)"] }, hooks: {
    Stop: group("sh .qoder/knit-hook.sh"), SessionStart: group("sh .workbuddy/knit-hook.sh"),
  } });
  writeFileSync(settings, own);
  assert.equal(knit(root, "init", "--force").code, 0);
  assert.equal(readFileSync(settings, "utf8"), own);
  assert.equal(existsSync(launcher), false);
  const explicit = knit(root, "init", "--force", "--qoder");
  assert.equal(explicit.code, 0, explicit.stderr);
  const backup = /^备份: (.+)\/$/m.exec(explicit.stdout)[1];
  assert.equal(readFileSync(join(root, backup, ".qoder/settings.json"), "utf8"), own);
  assert.equal(readFileSync(settings, "utf8"), template("qoder/settings.json"));
  for (const event of ["SessionStart", "UserPromptSubmit", "PreToolUse"]) {
    rmSync(launcher);
    const custom = JSON.stringify({ hooks: { [event]: group('sh "./.qoder/knit-hook.sh"') } });
    writeFileSync(settings, custom);
    const restored = initProject(root, true);
    assert.equal(readFileSync(join(root, restored.backupDir, ".qoder/settings.json"), "utf8"), custom);
    assert.equal(readFileSync(settings, "utf8"), template("qoder/settings.json"));
    assert.equal(readFileSync(launcher, "utf8"), template("qoder/knit-hook.sh"));
  }
});

test("已有的文件不动，缺的补上", (t) => {
  const dir = emptyDir(t);
  initProject(dir);
  appendFileSync(join(dir, ".knit", "workflow.yaml"), "# 项目自己加的\n");
  rmSync(join(dir, ".knit", "agents", "review.md"));
  writeFileSync(join(dir, ".knit", "standards", "a.md"), "项目自己写的\n");
  const contents = () => [...targets, ".knit/standards/a.md"].map((path) => readFileSync(join(dir, path), "utf8"));

  const second = knit(dir, "init");
  assert.equal(second.code, 0, second.stderr);
  assert.equal(
    second.stdout,
    `${[
      ...listed("已生成:", [".knit/agents/review.md"]),
      ...listed("已有，没有动:", targets.filter((target) => target !== ".knit/agents/review.md")),
      hostGuide,
    ].join("\n")}\n`,
  );
  assert.equal(readFileSync(join(dir, ".knit", "workflow.yaml"), "utf8"), `${template("workflow.yaml")}# 项目自己加的\n`);
  assert.equal(readFileSync(join(dir, ".knit", "standards", "a.md"), "utf8"), "项目自己写的\n");
  assert.equal(readFileSync(join(dir, ".knit", "agents", "review.md"), "utf8"), template("agents/review.md"));

  const before = contents();
  assert.deepEqual(initProject(dir), { created: [], restored: [], kept: targets, backupDir: null, task: null });
  assert.deepEqual(contents(), before);
});

test("项目里已经有任务时不建初始化任务，归档的也算", (t) => {
  const dir = emptyDir(t);
  initProject(dir);
  const [taskFile] = taskFiles(dir);
  const document = parseTaskDocument(readFileSync(join(dir, taskFile), "utf8")).document;
  const id = document.frontmatter.id;
  const again = () =>
    [false, true].forEach((force) => assert.deepEqual(initProject(dir, force),
      { created: [], restored: [], kept: targets, backupDir: null, task: null }));

  again();
  assert.deepEqual(taskFiles(dir), [taskFile]);

  assert.equal(knit(dir, "task", "cancel", id, "--reason", "不需要").code, 0);
  again();
  assert.deepEqual(taskFiles(dir), []);
  assert.equal(knit(dir, "task", "list").stdout, "没有任务\n");
  assert.equal(knit(dir, "task", "list", "--archive").stdout, `P1  ${id}  cancelled  完善项目的开发规范\n`);

  const [first, second] = writeArchiveHistory(dir, document);
  // 第一份 task.md 可读但写坏了：不读对应记录，也不到后面继续读。
  for (const path of [join(first, "record.json"), join(second, "task.md")]) {
    rmSync(path);
    mkdirSync(path);
  }
  again();
  assert.deepEqual(knit(dir, "init"), { code: 0, stdout: `${[...listed("已有，没有动:", targets), hostGuide].join("\n")}\n`, stderr: "" });
  assert.deepEqual(taskFiles(dir), []);
});

test("初始化任务的正文通得过确认", (t) => {
  const dir = emptyDir(t);
  initProject(dir);
  const id = parseTaskDocument(readFileSync(join(dir, taskFiles(dir)[0]), "utf8")).document.frontmatter.id;
  assert.deepEqual(knit(dir, "task", "ready", id), {
    code: 0,
    stdout: `已确认 完善项目的开发规范（${id}）：0 个场景\n提示：需求正文提到了受保护路径（.knit/standards/development.md）；执行者修改这些文件会直接判为失败，如需修改请改由主会话处理。\n`,
    stderr: "",
  });
  assert.equal(knit(dir, "task", "list").stdout, `P1  ${id}  ready  完善项目的开发规范\n`);
});

/** 一个初始化过的临时项目，不在 Git 仓库里。 */
function initialized(t) {
  const dir = mkdtempSync(join(tmpdir(), "knit-next-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  initProject(dir);
  return dir;
}

/** 目录下所有文件的相对路径，排过序。 */
const filesUnder = (dir) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1))
    .sort();

test("改过的先备份再恢复", (t) => {
  const dir = initialized(t);
  const changed = [".knit/workflow.yaml", ".knit/agents/implement.md"];
  appendFileSync(join(dir, ".knit", "workflow.yaml"), "# 项目自己加的\n");
  writeFileSync(join(dir, ".knit", "agents", "implement.md"), "项目自己改的\n");
  rmSync(join(dir, ".knit", "agents", "review.md"));

  const result = knit(dir, "init", "--force");
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(readdirSync(dir), [".knit"]);
  for (const item of CORE_TEMPLATES) assert.equal(readFileSync(join(dir, item.target), "utf8"), template(item.template));

  const backups = readdirSync(join(dir, ".knit", ".runtime", "backups"));
  assert.equal(backups.length, 1);
  assert.match(backups[0], /^\d{8}-\d{6}-\d{3}$/);
  const backupDir = join(dir, ".knit", ".runtime", "backups", backups[0]);
  assert.deepEqual(filesUnder(backupDir), [...changed].sort());
  assert.equal(readFileSync(join(backupDir, ".knit", "workflow.yaml"), "utf8"), `${template("workflow.yaml")}# 项目自己加的\n`);
  assert.equal(readFileSync(join(backupDir, ".knit", "agents", "implement.md"), "utf8"), "项目自己改的\n");

  assert.equal(
    result.stdout,
    `${[
      ...listed("已生成:", [".knit/agents/review.md"]),
      ...listed("已恢复成模板:", changed),
      `备份: .knit/.runtime/backups/${backups[0]}/`,
      ...listed("已有，没有动:", targets.filter((target) => target !== ".knit/agents/review.md" && !changed.includes(target))),
      hostGuide,
    ].join("\n")}\n`,
  );

  assert.deepEqual(initProject(dir, true), { created: [], restored: [], kept: targets, backupDir: null, task: null });
  assert.deepEqual(readdirSync(join(dir, ".knit", ".runtime", "backups")), backups);
});

test("其它宿主文件不启用桥接，显式补装后按已有副本恢复整个插件", (t) => {
  const dir = initialized(t);
  const plugin = ".agents/plugins/knit";
  mkdirSync(join(dir, ".agents/plugins/other"), { recursive: true });
  mkdirSync(join(dir, ".pi/extensions"), { recursive: true });
  initProject(dir, true);
  assert.equal(existsSync(join(dir, plugin)), false);
  assert.equal(existsSync(join(dir, ".pi/extensions/knit.ts")), false);

  initProject(dir, false, { agy: true });
  const rules = `${plugin}/rules/AGENTS.md`;
  writeFileSync(join(dir, rules), "项目的插件说明\n");
  rmSync(join(dir, plugin, "plugin.json"));
  rmSync(join(dir, plugin, "hooks.json"));
  initProject(dir);
  assert.equal(existsSync(join(dir, plugin, "hooks.json")), false);

  const restored = knit(dir, "init", "--force", "--pi");
  assert.equal(restored.code, 0, restored.stderr);
  for (const path of ["plugin.json", "hooks.json", "rules/AGENTS.md"]) {
    assert.equal(readFileSync(join(dir, plugin, path), "utf8"), template(`${plugin.slice(1)}/${path}`));
  }
  assert.equal(readFileSync(join(dir, ".pi/extensions/knit.ts"), "utf8"), template("pi/extensions/knit.ts"));
  const backup = join(dir, restored.stdout.match(/^备份: (.+)\/$/m)[1]);
  assert.deepEqual(filesUnder(backup), [rules]);
  assert.equal(readFileSync(join(backup, rules), "utf8"), "项目的插件说明\n");
});

test("普通 init 保留配置和忽略规则，force 备份后重置两者，项目规范和任务保留原文", (t) => {
  const dir = initialized(t);
  const changed = [".knit/config.json", ".knit/.gitignore"];
  writeFileSync(join(dir, changed[0]), '{ "handoff": { "fileBytes": 100 } }\n');
  appendFileSync(join(dir, changed[1]), "notes/\n");
  writeFileSync(join(dir, ".knit/standards/a.md"), "项目自己写的\n");
  assert.deepEqual(createTask(dir, draft).problems, []);
  const own = [".knit/standards/a.md", ...filesUnder(join(dir, ".knit/tasks")).map((path) => `.knit/tasks/${path}`)];
  const contents = (paths) => paths.map((path) => readFileSync(join(dir, path)));
  const before = contents(changed);
  const projectFiles = contents(own);
  assert.equal(knit(dir, "init").code, 0);
  assert.deepEqual(contents(changed), before);
  assert.equal(existsSync(join(dir, ".knit/.runtime/backups")), false);

  const result = knit(dir, "init", "--force");
  assert.equal(result.code, 0, result.stderr);
  const backup = join(dir, result.stdout.match(/^备份: (.+)\/$/m)[1]);
  assert.deepEqual(filesUnder(backup), changed.toSorted());
  assert.deepEqual(changed.map((path) => readFileSync(join(backup, path))), before);
  assert.deepEqual(contents(changed).map(String), [template("config.json"), template("gitignore")]);
  assert.deepEqual(contents(own), projectFiles);
});

test("流程模板通过校验", () => {
  const { workflow, validation } = parseWorkflow(template("workflow.yaml"));
  assert.deepEqual(validation.issues, []);
  assert.deepEqual(
    workflow.workflows.feature.stages.map((stage) => [stage.id, stage.model, stage.prompt, stage.resume]),
    [
      ["implement", null, ".knit/agents/implement.md", true],
      ["review", null, ".knit/agents/review.md", true],
    ],
  );
  const review = workflow.stages.review;
  assert.deepEqual(review.report, { verdict: ["pass", "changes_requested", "blocked"] });
  assert.deepEqual(review.onVerdict, { changes_requested: "implement", blocked: "review" });
  assert.notEqual(template("agents/implement.md").trim(), "");
  assert.notEqual(template("agents/review.md").trim(), "");
});

test("内置角色模板的当前 SHA-256 必须登记在各自的历史表中", () => {
  const files = readdirSync(new URL("../assets/templates/agents/", import.meta.url));
  for (const file of files.filter((name) => name.endsWith(".md"))) {
    const path = "agents/" + file;
    const item = CORE_TEMPLATES.find((item) => item.template === path);
    const hash = sha256Text(template(path).replaceAll("\r\n", "\n"));
    assert.ok(item?.agentHashes?.includes(hash), path + " 缺少指纹 " + hash);
  }
});

function upgradeFixture(t) {
  const dir = emptyDir(t);
  mkdirSync(join(dir, ".knit"));
  upgradeProject(dir);
  return dir;
}

const oldImplement = readFileSync(new URL("fixtures/agents/implement-d039afe.md", import.meta.url), "utf8");
const oldReview = readFileSync(new URL("fixtures/agents/review-8397d81.md", import.meta.url), "utf8");

test("upgrade 在无 Git 项目按原字节备份并更新旧角色，重复升级无变更", (t) => {
  const dir = upgradeFixture(t);
  const originals = {
    ".knit/agents/implement.md": oldImplement.replace(/\r?\n/g, "\r\n"),
    ".knit/agents/review.md": oldReview,
  };
  for (const [path, value] of Object.entries(originals)) writeFileSync(join(dir, path), value);
  const first = upgradeProject(dir);
  assert.deepEqual(first.updated, Object.keys(originals));
  assert.ok(first.backupDir.startsWith(".knit/.runtime/backups/"));
  assert.deepEqual(filesUnder(join(dir, first.backupDir)), Object.keys(originals));
  for (const [path, value] of Object.entries(originals)) {
    assert.deepEqual(readFileSync(join(dir, first.backupDir, path)), Buffer.from(value));
    assert.equal(readFileSync(join(dir, path), "utf8"), template(path.slice(".knit/".length)));
  }
  const repeated = upgradeProject(dir);
  assert.deepEqual(repeated.kept, targets);
  assert.equal(repeated.backupDir, null);
  assert.equal(readdirSync(join(dir, ".knit/.runtime/backups")).length, 1);
});

test("upgrade 保留当前版角色的 CRLF，补齐缺失角色，无自定义提示和备份", (t) => {
  const dir = upgradeFixture(t);
  const current = template("agents/review.md").replace(/\r?\n/g, "\r\n");
  writeFileSync(join(dir, ".knit/agents/review.md"), current);
  rmSync(join(dir, ".knit/agents/repro.md"));
  const result = upgradeProject(dir);
  assert.deepEqual(result.created, [".knit/agents/repro.md"]);
  assert.ok(result.kept.includes(".knit/agents/review.md"));
  assert.deepEqual(result.customized, []);
  assert.equal(result.backupDir, null);
  assert.equal(readFileSync(join(dir, ".knit/agents/review.md"), "utf8"), current);
  assert.equal(readFileSync(join(dir, ".knit/agents/repro.md"), "utf8"), template("agents/repro.md"));
});

test("upgrade 保留跨角色拷贝、空格、尾行和未知字节差异，不做备份", (t) => {
  const dir = upgradeFixture(t);
  const custom = {
    ".knit/agents/implement.md": Buffer.from(oldReview),
    ".knit/agents/review.md": Buffer.from(oldReview + " "),
    ".knit/agents/repro.md": Buffer.from(template("agents/repro.md") + "\n"),
    ".knit/agents/investigate.md": Buffer.from([0xff, 0x0d, 0x0a]),
  };
  for (const [path, data] of Object.entries(custom)) writeFileSync(join(dir, path), data);
  const result = upgradeProject(dir);
  assert.deepEqual(result.customized, Object.keys(custom));
  assert.equal(result.backupDir, null);
  for (const [path, data] of Object.entries(custom)) assert.deepEqual(readFileSync(join(dir, path)), data);
});

test("upgrade 跳过角色文件链接、悬空链接和链接目录下的旧版及缺失项", (t) => {
  const dir = upgradeFixture(t);
  const external = emptyDir(t);
  const agents = join(dir, ".knit/agents");
  writeFileSync(join(external, "implement.md"), oldImplement);
  for (const file of ["implement.md", "review.md"]) {
    rmSync(join(agents, file));
    symlinkSync(join(external, file), join(agents, file));
  }
  const files = upgradeProject(dir);
  assert.deepEqual(files.linked, [".knit/agents/implement.md", ".knit/agents/review.md"]);
  assert.equal(files.backupDir, null);
  for (const file of ["implement.md", "review.md"]) assert.equal(readlinkSync(join(agents, file)), join(external, file));
  assert.equal(readFileSync(join(external, "implement.md"), "utf8"), oldImplement);
  rmSync(agents, { recursive: true });
  symlinkSync(external, agents, "dir");
  const directory = upgradeProject(dir);
  assert.deepEqual(directory.linked, targets.filter((path) => path.startsWith(".knit/agents/")));
  assert.equal(directory.backupDir, null);
  assert.equal(readlinkSync(agents), external);
  assert.deepEqual(readdirSync(external), ["implement.md"]);
  assert.equal(readFileSync(join(external, "implement.md"), "utf8"), oldImplement);
});

test("upgrade 从子目录升级已安装的四种宿主，保留项目定制，再次升级无新备份", (t) => {
  const dir = project(t);
  initProject(dir, false, { pi: true, agy: true, workbuddy: true, qoder: true });
  const nested = join(dir, "src");
  mkdirSync(nested);
  const content = (path) => readFileSync(join(dir, path), "utf8");
  const custom = {
    ".knit/workflow.yaml": template("workflow.yaml").replace("# model: provider/模型", "model: custom/model"),
    ".knit/agents/implement.md": "实现用项目自己的提示词\r\n",
    ".knit/agents/review.md": "审查提示词，没有结尾换行",
  };
  const command = (command) => ({ type: "command", command });
  const local = command('echo "./.workbuddy/knit-hook.sh"');
  const foreign = command("sh .qoder/knit-hook.sh user-prompt-submit");
  const workbuddy = JSON.parse(template("workbuddy/settings.json")).hooks;
  const qoder = JSON.parse(template("qoder/settings.json")).hooks;
  const settings = { theme: "dark", permissions: { deny: ["Write(*)"] }, hooks: {
    SessionStart: [{ hooks: [local, command('sh "./.workbuddy/knit-hook.sh" old'), foreign] }, ...workbuddy.SessionStart],
    UserPromptSubmit: [{ matcher: "project", hooks: [foreign, command("sh .workbuddy/knit-hook.sh old\nproject-check")] }],
    PreToolUse: [{ matcher: ".*", hooks: [foreign, ...workbuddy.PreToolUse[0].hooks, local], description: "用户的规则" }],
    Stop: [{ hooks: [command("sh .workbuddy/knit-hook.sh stop")] }],
  } };
  const qoderSettings = { hooks: { UserPromptSubmit: qoder.UserPromptSubmit }, permissions: { allow: ["Read(*)"] } };
  const changed = {
    ".knit/config.json": JSON.stringify({ model: "obsolete", handoff: { fileBytes: 321, totalBytes: "64k", oldCap: 8 },
      run: { mode: "background" }, worktree: { autoMerge: true, setup: ["  npm ci  "] } }),
    ".knit/.gitignore": "# 项目规则\r\nnotes/\r\n!notes/keep.txt",
    ".pi/extensions/knit.ts": "旧 Pi 桥接\n",
    ".agents/plugins/knit/rules/AGENTS.md": "旧插件规则\n",
    ".workbuddy/knit-hook.sh": "旧启动脚本\n",
    ".workbuddy/settings.json": JSON.stringify(settings),
    ".qoder/settings.json": JSON.stringify(qoderSettings),
  };
  const missing = [".agents/plugins/knit/hooks.json", ".qoder/knit-hook.sh"];
  Object.entries({ ...custom, ...changed }).forEach(([path, text]) => writeFileSync(join(dir, path), text));
  missing.forEach((path) => rmSync(join(dir, path)));
  const result = knit(nested, "upgrade");
  assert.equal(result.code, 0, result.stderr);
  for (const label of ["已补齐", "已更新", "已合并", "已保留", "流程校验通过", "清理 model", "清理 handoff.oldCap",
    "替换 handoff.totalBytes", "新增 runtime.retainDays", "新增 worktree.setupTimeoutSeconds", "更新 SessionStart", "新增 UserPromptSubmit", "更新 PreToolUse"]) {
    assert.ok(result.stdout.includes(label), label);
  }
  assert.ok(result.stdout.includes(listed("已保留用户自定义角色（与当前内置模板不同）",
    [".knit/agents/implement.md", ".knit/agents/review.md"]).join("\n")));
  const backup = result.stdout.match(/^备份目录 (.+)\/$/m)[1];
  assert.ok(result.stdout.includes(`原件 ${backup}/.knit/config.json`));
  assert.deepEqual(filesUnder(join(dir, backup)), Object.keys(changed).sort());
  Object.entries(changed).forEach(([path, text]) => assert.equal(content(`${backup}/${path}`), text));
  Object.entries(custom).forEach(([path, text]) => assert.equal(content(path), text));
  assert.deepEqual(loadConfig(dir), { problems: [], config: {
    handoff: { fileBytes: 321, totalBytes: 65536 }, run: { mode: "background" }, runtime: { retainDays: 14 },
    worktree: { enabled: true, autoMerge: true, setup: ["  npm ci  "], setupTimeoutSeconds: null },
  } });
  assert.equal(content(".knit/.gitignore"), `${changed[".knit/.gitignore"]}\r\n.runtime/\r\n`);
  assert.deepEqual(JSON.parse(content(".workbuddy/settings.json")), { ...settings, hooks: {
    ...settings.hooks,
    SessionStart: [{ hooks: [local, ...workbuddy.SessionStart[0].hooks, foreign] }],
    UserPromptSubmit: [...settings.hooks.UserPromptSubmit, ...workbuddy.UserPromptSubmit],
    PreToolUse: [{ matcher: ".*", hooks: [foreign], description: "用户的规则" }, ...workbuddy.PreToolUse,
      { matcher: ".*", hooks: [local], description: "用户的规则" }],
  } });
  assert.deepEqual(JSON.parse(content(".qoder/settings.json")), { ...qoderSettings, hooks: qoder });
  for (const path of [...missing, ".pi/extensions/knit.ts", ".agents/plugins/knit/rules/AGENTS.md", ".workbuddy/knit-hook.sh"]) {
    assert.equal(content(path), template(path.slice(1)));
  }
  const snapshot = () => filesUnder(dir).map((path) => [path, content(path)]);
  const before = snapshot();
  const repeated = knit(dir, "upgrade");
  assert.equal(repeated.code, 0, repeated.stderr);
  assert.match(repeated.stdout, /本次无需备份\n流程校验通过/);
  assert.doesNotMatch(repeated.stdout, /已更新|已合并|已补齐/);
  assert.deepEqual(snapshot(), before);
});

test("upgrade 在任何写入前拒绝损坏的 JSON，force 可备份损坏原件并重置", (t) => {
  const dir = initialized(t);
  initProject(dir, false, { qoder: true });
  const config = ".knit/config.json";
  const settings = ".qoder/settings.json";
  const broken = "{ invalid JSON\r\n";
  writeFileSync(join(dir, settings), broken);
  writeFileSync(join(dir, ".knit/.gitignore"), "private/\n");
  rmSync(join(dir, ".knit/agents/review.md"));
  for (const path of [config, settings]) {
    writeFileSync(join(dir, config), path === config ? broken : '{"old":true}');
    const snapshot = () => filesUnder(dir).map((file) => [file, readFileSync(join(dir, file))]);
    const before = snapshot();
    const refused = knit(dir, "upgrade");
    assert.equal(refused.code, 1);
    assert.ok(refused.stderr.includes(path), refused.stderr);
    assert.match(refused.stderr, /不是合法的 JSON.*手工修复.*knit init --force/);
    assert.deepEqual(snapshot(), before);
    assert.equal(existsSync(join(dir, ".knit/.runtime/backups")), false);
  }
  writeFileSync(join(dir, config), broken);
  const reset = knit(dir, "init", "--force");
  assert.equal(reset.code, 0, reset.stderr);
  const backup = join(dir, reset.stdout.match(/^备份: (.+)\/$/m)[1]);
  assert.deepEqual(filesUnder(backup), [config, settings, ".knit/.gitignore"].sort());
  for (const path of [config, settings]) assert.equal(readFileSync(join(backup, path), "utf8"), broken);
  for (const item of CORE_TEMPLATES) assert.equal(readFileSync(join(dir, item.target), "utf8"), template(item.template));
  assert.equal(readFileSync(join(dir, settings), "utf8"), template(settings.slice(1)));
});

test("upgrade 提示初始化，按显式宿主补装，保留无关设置且不创建初始化任务", (t) => {
  const dir = emptyDir(t);
  const refused = knit(dir, "upgrade", "--agy");
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /\.knit\/.*knit init/);
  assert.deepEqual(readdirSync(dir), []);
  mkdirSync(join(dir, ".knit"));
  for (const host of ["qoder", "workbuddy"]) mkdirSync(join(dir, `.${host}`));
  const settings = '{"permissions":{"deny":["Write(*)"]}}\n';
  writeFileSync(join(dir, ".workbuddy/settings.json"), settings);
  writeFileSync(join(dir, ".qoder/settings.json"), settings);
  const result = knit(dir, "upgrade", "--qoder", "--pi");
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /流程校验通过/);
  assert.deepEqual(readdirSync(join(dir, ".knit")).sort(), [".gitignore", ".runtime", "agents", "config.json", "workflow.yaml"]);
  assert.equal(existsSync(join(dir, ".pi/extensions/knit.ts")), true);
  assert.deepEqual(readdirSync(join(dir, ".workbuddy")), ["settings.json"]);
  assert.equal(readFileSync(join(dir, ".workbuddy/settings.json"), "utf8"), settings);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, ".qoder/settings.json"))), {
    ...JSON.parse(settings), ...JSON.parse(template("qoder/settings.json")),
  });
});

test("共享钩子容器形状冲突或备份无法创建时，upgrade 在写项目文件前退出", (t) => {
  const dir = project(t);
  mkdirSync(join(dir, ".workbuddy"));
  const file = join(dir, ".workbuddy/settings.json");
  for (const [settings, problem] of [[[], /JSON 对象/], [{ hooks: null }, /hooks 必须是对象/],
    [{ hooks: { PreToolUse: { custom: true } } }, /hooks.PreToolUse 必须是数组/]]) {
    writeFileSync(file, JSON.stringify(settings));
    assert.throws(() => upgradeProject(dir, { workbuddy: true }), problem);
    assert.equal(readFileSync(file, "utf8"), JSON.stringify(settings));
    assert.deepEqual(readdirSync(join(dir, ".knit")), []);
    assert.deepEqual(readdirSync(join(dir, ".workbuddy")), ["settings.json"]);
  }
  mkdirSync(join(dir, ".knit/.runtime"));
  writeFileSync(join(dir, ".knit/.runtime/backups"), "保留的同名文件");
  writeFileSync(file, "{}");
  assert.throws(() => upgradeProject(dir, { workbuddy: true }), /backups/);
  assert.deepEqual(readdirSync(join(dir, ".knit")), [".runtime"]);
  assert.deepEqual(readdirSync(join(dir, ".workbuddy")), ["settings.json"]);
  assert.equal(readFileSync(file, "utf8"), "{}");
});

test("upgrade 保留有问题的流程，最后一次校验逐行诊断旧字段和 YAML 语法", (t) => {
  const dir = project(t);
  const file = join(dir, ".knit/workflow.yaml");
  const old = "version: 1\nstages:\n  implement:\n    outdated: true\nretired: true\nworkflows: {feature: {stages: [implement]}}\n";
  writeFileSync(file, old);
  const invalid = knit(dir, "upgrade");
  assert.equal(invalid.code, 1);
  assert.match(invalid.stdout, /已补齐/);
  assert.match(invalid.stderr, /按行号调整 .knit\/workflow.yaml/);
  assert.match(invalid.stderr, /第 4 行.*outdated/);
  assert.match(invalid.stderr, /第 5 行.*retired/);
  assert.equal(readFileSync(file, "utf8"), old);
  assert.equal(readFileSync(join(dir, ".knit/agents/review.md"), "utf8"), template("agents/review.md"));
  const badYaml = "version: 1\nstages: ]\n";
  writeFileSync(file, badYaml);
  assert.match(upgradeProject(dir).workflowProblems.join("\n"), /第 2 行.*YAML 解析失败/);
  assert.equal(readFileSync(file, "utf8"), badYaml);
  assert.equal(existsSync(join(dir, ".knit/.runtime/backups")), false);
});

test("配置模板显式写出运行时各项缺省值", (t) => {
  const dir = project(t);
  writeFileSync(join(dir, ".knit/config.json"), template("config.json"));
  assert.deepEqual(loadConfig(dir), { problems: [], config: {
    handoff: { fileBytes: 16384, totalBytes: 65536 }, run: { mode: "auto" }, runtime: { retainDays: 14 },
    worktree: { enabled: true, setup: [], setupTimeoutSeconds: null, autoMerge: false },
  } });
});

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

const cli = new URL("../dist/cli/knit.js", import.meta.url).pathname;

/** 运行 knit，`closed` 那一路输出在它写之前就关掉；返回退出码和另一路输出的内容。 */
async function withClosedPipe(args, closed) {
  const child = spawn(process.execPath, [cli, ...args], { stdio: ["ignore", "pipe", "pipe"] });
  child[closed].destroy();
  const other = child[closed === "stdout" ? "stderr" : "stdout"];
  let text = "";
  other.setEncoding("utf8").on("data", (chunk) => (text += chunk));
  const [code] = await once(child, "close");
  return { code, text };
}

test("--version 输出根目录 package.json 的版本且退出码为 0", () => {
  const r = spawnSync(process.execPath, [cli, "--version"], { encoding: "utf8" });
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), pkg.version);
});

test("输出接在已经关掉的管道上时不报错，退出码照旧", async (t) => {
  const dir = project(t);

  // 像 `knit task list | grep -q …`：命令成功，标准输出没有人读了。
  assert.deepEqual(await withClosedPipe(["task", "list", "--dir", dir], "stdout"), { code: 0, text: "" });
  // 命令失败、标准错误没有人读了：退出码还是 1。
  assert.deepEqual(await withClosedPipe(["task", "show", "k-nope", "--dir", dir], "stderr"), { code: 1, text: "" });
});
