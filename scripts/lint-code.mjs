import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const ts = require("typescript");

function walkTs(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walkTs(full));
    else if (entry.name.endsWith(".ts")) files.push(full);
  }
  return files.sort();
}

function loc(sf, node, displayPath) {
  const { line, character } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
  return `${displayPath}:${line + 1}:${character + 1}`;
}

function endsAbruptly(node) {
  if (!node) return false;
  if (
    ts.isReturnStatement(node) ||
    ts.isThrowStatement(node) ||
    ts.isBreakStatement(node) ||
    ts.isContinueStatement(node)
  ) {
    return true;
  }
  if (ts.isBlock(node)) return endsAbruptly(node.statements[node.statements.length - 1]);
  if (ts.isIfStatement(node) && node.elseStatement) {
    return endsAbruptly(node.thenStatement) && endsAbruptly(node.elseStatement);
  }
  return false;
}

function isPureBarrel(sf) {
  if (sf.statements.length === 0) return false;
  let hasExportFrom = false;
  for (const stmt of sf.statements) {
    if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier) {
      hasExportFrom = true;
      continue;
    }
    return false;
  }
  return hasExportFrom;
}

function collectAssignedNames(scopeNode) {
  const assigned = new Set();
  function markTarget(expr) {
    if (!expr) return;
    if (ts.isIdentifier(expr)) {
      assigned.add(expr.text);
      return;
    }
    if (ts.isArrayLiteralExpression(expr)) {
      for (const el of expr.elements) markTarget(el);
      return;
    }
    if (ts.isObjectLiteralExpression(expr)) {
      for (const prop of expr.properties) {
        if (ts.isShorthandPropertyAssignment(prop)) assigned.add(prop.name.text);
        else if (ts.isPropertyAssignment(prop)) markTarget(prop.initializer);
        else if (ts.isSpreadAssignment(prop)) markTarget(prop.expression);
      }
      return;
    }
    if (ts.isSpreadElement(expr)) markTarget(expr.expression);
  }
  function visit(node) {
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      if (op >= ts.SyntaxKind.FirstAssignment && op <= ts.SyntaxKind.LastAssignment) {
        markTarget(node.left);
      }
    } else if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)
    ) {
      markTarget(node.operand);
    } else if (ts.isForInStatement(node) || ts.isForOfStatement(node)) {
      if (!ts.isVariableDeclarationList(node.initializer)) markTarget(node.initializer);
    }
    ts.forEachChild(node, visit);
  }
  visit(scopeNode);
  return assigned;
}

export function lintSource(displayPath, source) {
  const sf = ts.createSourceFile(displayPath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const issues = [];

  if (isPureBarrel(sf)) {
    issues.push(`${displayPath}:1:1 禁止创建无逻辑增量的空壳重导出文件（barrel）；请直接从原模块导入或将实际逻辑合入目标文件。`);
  }

  function visit(node) {
    if (node.kind === ts.SyntaxKind.AnyKeyword) {
      issues.push(`${loc(sf, node, displayPath)} 禁止使用 any；请改用具体类型、泛型或 unknown 并在边界做类型收窄。`);
    }
    if (ts.isNamespaceImport(node)) {
      issues.push(`${loc(sf, node, displayPath)} 禁止使用 import * as；请改用具名导入以明确依赖面。`);
    }
    if (ts.isImportTypeNode(node)) {
      issues.push(`${loc(sf, node, displayPath)} 禁止在类型位置写 import("...")；请在文件顶部使用 import type { ... } from "..."。`);
    }
    if (ts.isIfStatement(node) && node.elseStatement && endsAbruptly(node.thenStatement)) {
      issues.push(`${loc(sf, node.elseStatement, displayPath)} if 分支已通过 return/throw/continue/break 提前结束，禁止再写冗余 else；请去掉 else 直接写后续逻辑。`);
    }
    if (ts.isVariableStatement(node) && (node.declarationList.flags & ts.NodeFlags.Let) !== 0) {
      const assigned = collectAssignedNames(node.parent);
      for (const decl of node.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && decl.initializer && !assigned.has(decl.name.text)) {
          issues.push(`${loc(sf, decl, displayPath)} 变量 "${decl.name.text}" 声明后从未被重新赋值；请改用 const。`);
        }
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sf);
  return issues;
}

export function lintProject(root = resolve(fileURLToPath(new URL("..", import.meta.url)))) {
  const files = walkTs(join(root, "src"));
  const issues = files.flatMap((file) => lintSource(relative(root, file).replaceAll("\\", "/"), readFileSync(file, "utf8")));
  return { filesCount: files.length, issues };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const { filesCount, issues } = lintProject();
  if (issues.length > 0) {
    console.error(`静态代码检查发现 ${issues.length} 处问题：\n${issues.map((item) => `- ${item}`).join("\n")}`);
    process.exit(1);
  }
  console.log(`静态代码检查通过（已扫描 ${filesCount} 个 TypeScript 文件）。`);
}
