import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, normalize, relative, resolve, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { lintProject, lintSource } from "../scripts/lint-code.mjs";

const require = createRequire(import.meta.url);
const ts = require("typescript");

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

function walkTs(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walkTs(full));
    else if (entry.name.endsWith(".ts")) files.push(full);
  }
  return files.sort();
}

function relativeSpecifiers(displayPath, source) {
  const sf = ts.createSourceFile(displayPath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const refs = [];
  function visit(node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      if (spec.startsWith(".")) {
        const line = sf.getLineAndCharacterOfPosition(node.moduleSpecifier.getStart(sf)).line + 1;
        refs.push({ spec, line });
      }
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length === 1 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      const spec = node.arguments[0].text;
      if (spec.startsWith(".")) {
        const line = sf.getLineAndCharacterOfPosition(node.arguments[0].getStart(sf)).line + 1;
        refs.push({ spec, line });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return refs;
}

function checkLayerImports(relPath, source) {
  const parts = relPath.split("/");
  const layer = parts[1];
  const violations = [];
  for (const { spec, line } of relativeSpecifiers(relPath, source)) {
    const resolved = normalize(join(dirname(relPath), spec)).replace(/\.js$/, ".ts").split(sep).join("/");
    const targetParts = resolved.split("/");
    const targetLayer = targetParts[1];
    if (layer === "contracts" && targetLayer !== "contracts") {
      violations.push(`${relPath}:${line} contracts/ 禁止依赖 ${targetLayer}/（${resolved}）；请保持 contracts/ 仅包含无依赖契约。`);
    } else if (layer === "domain" && !["domain", "contracts"].includes(targetLayer)) {
      violations.push(`${relPath}:${line} domain/ 禁止依赖 ${targetLayer}/（${resolved}）；请保持 domain/ 为纯计算层，仅依赖 contracts/ 或 domain/。`);
    } else if (layer === "infrastructure" && !["infrastructure", "contracts"].includes(targetLayer)) {
      violations.push(`${relPath}:${line} infrastructure/ 禁止反向依赖 ${targetLayer}/（${resolved}）；请将共享原语下沉到 infrastructure/ 或把编排移回 application/。`);
    } else if (layer === "adapters" && targetLayer === "adapters") {
      const fromAdapter = parts[2];
      const toAdapter = targetParts[2];
      if (fromAdapter && toAdapter && fromAdapter !== toAdapter && !fromAdapter.endsWith(".ts") && !toAdapter.endsWith(".ts")) {
        violations.push(`${relPath}:${line} 禁止跨适配器目录互导（${fromAdapter}/ -> ${toAdapter}/）；请将共用原语下沉到 infrastructure/ 或 adapters/ 顶层共享模块。`);
      }
    }
  }
  return violations;
}

test("全仓源码满足分层依赖与适配器隔离边界（零豁免）", () => {
  const violations = walkTs(join(ROOT, "src")).flatMap((file) => {
    const rel = relative(ROOT, file).split(sep).join("/");
    return checkLayerImports(rel, readFileSync(file, "utf8"));
  });
  assert.deepEqual(violations, [], `发现跨层或跨适配器依赖违规：\n${violations.join("\n")}`);
});

test("分层检查准确拦截跨层越界与跨适配器互导并给出修法", () => {
  const domainViolation = checkLayerImports("src/domain/sample.ts", 'import { safeJoin } from "../infrastructure/paths.js";\n');
  assert.equal(domainViolation.length, 1);
  assert.match(domainViolation[0], /src\/domain\/sample\.ts:1.*domain\/ 禁止依赖 infrastructure\//);

  const infraViolation = checkLayerImports("src/infrastructure/sample.ts", 'import { x } from "../application/handoff.js";\n');
  assert.equal(infraViolation.length, 1);
  assert.match(infraViolation[0], /infrastructure\/ 禁止反向依赖 application\//);

  const adapterViolation = checkLayerImports("src/adapters/pi/sample.ts", 'import { y } from "../antigravity/protocol.js";\n');
  assert.equal(adapterViolation.length, 1);
  assert.match(adapterViolation[0], /禁止跨适配器目录互导/);

  const sharedTopAdapter = checkLayerImports("src/adapters/qoder/sample.ts", 'import { desktopHostHook } from "../desktop-host-hook.js";\n');
  assert.deepEqual(sharedTopAdapter, []);
});

test("静态代码检查：基线零报错、精准拦截 6 类违规且放行合理 let/else", () => {
  const baseline = lintProject(ROOT);
  assert.ok(baseline.filesCount > 0);
  assert.deepEqual(baseline.issues, []);

  // 负例：6 类硬边界违规全部命中并带文件:行号与修法
  const bad = [
    'import * as fs from "node:fs";',
    'export function f(x: any): import("./a.js").Foo {',
    "  let neverReassigned = 1;",
    "  if (x) { return neverReassigned; } else { return fs; }",
    "}",
  ].join("\n");
  const badIssues = lintSource("src/sample/bad.ts", bad);
  assert.ok(badIssues.some((m) => m.includes("src/sample/bad.ts:1") && m.includes("import * as")));
  assert.ok(badIssues.some((m) => m.includes("src/sample/bad.ts:2") && m.includes("any")));
  assert.ok(badIssues.some((m) => m.includes("src/sample/bad.ts:2") && m.includes('import("...")')));
  assert.ok(badIssues.some((m) => m.includes("src/sample/bad.ts:3") && m.includes("const")));
  assert.ok(badIssues.some((m) => m.includes("src/sample/bad.ts:4") && m.includes("冗余 else")));

  const barrelIssues = lintSource("src/sample/index.ts", 'export { a } from "./a.js";\n');
  assert.equal(barrelIssues.length, 1);
  assert.match(barrelIssues[0], /src\/sample\/index\.ts:1:1.*barrel/);

  // 正例：合理重赋值的 let 与互斥副作用 else 放行
  const good = [
    "export function g(flag: boolean): number {",
    "  let cursor = 0;",
    "  if (flag) cursor += 1;",
    "  else cursor += 2;",
    "  return cursor;",
    "}",
  ].join("\n");
  assert.deepEqual(lintSource("src/sample/good.ts", good), []);
});
