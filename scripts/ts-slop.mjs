#!/usr/bin/env node
import { existsSync, readdirSync, statSync } from "node:fs";
// Anti-slop gate for the Effect v4 code (packages/** and apps/console/**).
// Every rule here exists because a cheap worker will violate it without
// noticing. A violation is legal only with an inline marker carrying a
// written reason:
//
//   const x = Date.now() // slop: clock service lives behind this adapter
//
// Run: node scripts/ts-slop.mjs   (also part of `npm run lint`)
//
// Parses through the TypeScript 7.1 sync API (the 7.0 release shipped no
// JS API; 7.1 exposes it under typescript/sync and typescript/ast).
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const { API } = require("typescript/sync");
const { SyntaxKind: K } = require("typescript/ast");
const is = require("typescript/ast/is");

const ROOT = path.join(import.meta.dirname, "..");
const SCOPE_DIRS = ["packages", "apps/console"];
const MAX_LINES = 300;
const MAX_COMPLEXITY = 15;
const ENTRY =
  /(?<root>^|[/\\])(?:main|entry[.]client|entry[.]server|serve)[.]ts$/u;
const SLOP = /\/\/\s*slop:\s*\S/u;

const violations = [];

const walk = (dir) => {
  const out = [];
  if (!existsSync(dir)) {
    return out;
  }
  for (const entry of readdirSync(dir)) {
    const filePath = path.join(dir, entry);
    if (entry === "node_modules" || entry === "dist") {
      continue;
    }
    if (statSync(filePath).isDirectory()) {
      out.push(...walk(filePath));
    } else if (/\.(?<ext>ts|tsx)$/u.test(entry)) {
      out.push(filePath);
    }
  }
  return out;
};

const report = (file, node, rule, detail) => {
  const pos = file.getLineAndCharacterOfPosition(node.getStart());
  const text = file.text.split("\n")[pos.line] ?? "";
  if (SLOP.test(text)) {
    return;
  }
  violations.push(
    `${path.relative(ROOT, file.fileName)}:${pos.line + 1} ${rule}: ${detail}`
  );
};

const isUiFile = (name) => /[\\/]apps[\\/]console[\\/]web[\\/]/u.test(name);
const isDesignPkg = (name) => /[\\/]packages[\\/]design[\\/]/u.test(name);

const DECISION_KINDS = new Set([
  K.IfStatement,
  K.ForStatement,
  K.ForOfStatement,
  K.ForInStatement,
  K.WhileStatement,
  K.DoStatement,
  K.CaseClause,
]);

const checkTypes = (file, node) => {
  if (node.kind === K.AnyKeyword) {
    report(file, node, "no-any", "the any type; use unknown or a schema");
  }
  if (is.isAsExpression(node) && node.type.getText(file) !== "const") {
    report(
      file,
      node,
      "no-assertion",
      "type assertion; let the types carry it"
    );
  }
  if (is.isNonNullExpression(node)) {
    report(
      file,
      node,
      "no-non-null-assertion",
      "handle the missing case instead"
    );
  }
};

const checkFlow = (file, node) => {
  if (is.isThrowStatement(node)) {
    report(file, node, "no-throw", "fail through the Effect error channel");
  }
  if (is.isTryStatement(node)) {
    report(
      file,
      node,
      "no-try-catch",
      "adapter edges only, with a written reason"
    );
  }
  if (is.isExportAssignment(node)) {
    report(file, node, "no-default-export", "name what you export");
  }
};

const checkAccess = (file, node) => {
  const reachesEnv =
    is.isPropertyAccessExpression(node) &&
    is.isIdentifier(node.expression) &&
    node.expression.text === "process" &&
    node.name.text === "env";
  if (reachesEnv) {
    report(file, node, "no-process-env", "configuration comes through Config");
  }
};

const checkIdentifierCall = (file, node, name) => {
  if (name === "fetch") {
    report(
      file,
      node,
      "no-fetch",
      "use an HttpClient service, never global fetch"
    );
  }
  if (name === "setTimeout" || name === "setInterval") {
    report(file, node, "no-set-timeout", "use Effect.sleep or Schedule");
  }
};

const checkMethodCall = (file, node, lhs, name, fileName) => {
  if (lhs === "Date" && (name === "now" || name === "parse")) {
    report(file, node, "no-date-now", "use the Clock service");
  }
  if (lhs === "Math" && name === "random") {
    report(file, node, "no-math-random", "use the Random service");
  }
  const isEffectRun =
    lhs === "Effect" &&
    /^run(?:Fork|Promise|PromiseExit|Sync|SyncExit|Callback)/u.test(name) &&
    !ENTRY.test(fileName);
  if (isEffectRun) {
    report(file, node, "no-effect-run", "entry points only");
  }
};

const checkCall = (file, node, fileName) => {
  const callee = node.expression;
  if (is.isIdentifier(callee)) {
    checkIdentifierCall(file, node, callee.text);
    return;
  }
  if (
    is.isPropertyAccessExpression(callee) &&
    is.isIdentifier(callee.expression)
  ) {
    checkMethodCall(
      file,
      node,
      callee.expression.text,
      callee.name.text,
      fileName
    );
  }
};

const checkImports = (file, node, fileName) => {
  if (!is.isImportDeclaration(node)) {
    return;
  }
  const spec = node.moduleSpecifier.text;
  if (isUiFile(fileName) && /[\\/]server[\\/]/u.test(spec)) {
    report(file, node, "boundary", "the web app must not import server code");
  }
  const escapesDesign =
    isDesignPkg(fileName) &&
    spec.startsWith(".") &&
    !isDesignPkg(path.join(fileName, "..", spec));
  if (escapesDesign) {
    report(file, node, "boundary", "the design package imports app code");
  }
};

const checkUiLiteral = (file, node, fileName) => {
  const rawColor =
    is.isStringLiteral(node) &&
    isUiFile(fileName) &&
    !isDesignPkg(fileName) &&
    /#[0-9a-fA-F]{3,8}\b/u.test(node.text);
  if (rawColor) {
    report(
      file,
      node,
      "ui-token",
      `raw color ${node.text}; use a design token`
    );
  }
};

const countComplexity = (node) => {
  let complexity = 0;
  const count = (n) => {
    if (DECISION_KINDS.has(n.kind) || is.isConditionalExpression(n)) {
      complexity += 1;
    }
    if (n.kind === K.AmpersandAmpersandToken || n.kind === K.BarBarToken) {
      complexity += 1;
    }
    n.forEachChild(count);
  };
  node.forEachChild(count);
  return complexity;
};

const checkFunctionShape = (file, node) => {
  const isFunction =
    is.isFunctionDeclaration(node) ||
    is.isArrowFunction(node) ||
    is.isMethodDeclaration(node);
  if (!isFunction) {
    return;
  }
  const complexity = countComplexity(node);
  if (complexity <= MAX_COMPLEXITY) {
    return;
  }
  const pos = file.getLineAndCharacterOfPosition(node.getStart());
  const text = file.text.split("\n")[pos.line] ?? "";
  if (!SLOP.test(text)) {
    violations.push(
      `${path.relative(ROOT, file.fileName)}:${pos.line + 1} complexity: ${complexity} decision points (max ${MAX_COMPLEXITY})`
    );
  }
};

const checkLine = (fileName, i, text) => {
  if (SLOP.test(text)) {
    return;
  }
  if (/@ts-ignore|@ts-expect-error/u.test(text)) {
    violations.push(
      `${path.relative(ROOT, fileName)}:${i + 1} no-suppression: fix the type error, or write a slop reason`
    );
  }
  if (/\bconsole\.(?:log|error|warn|info|debug)\(/u.test(text)) {
    violations.push(
      `${path.relative(ROOT, fileName)}:${i + 1} no-console: use the Logger service`
    );
  }
  const rawPx =
    isUiFile(fileName) &&
    !isDesignPkg(fileName) &&
    /(?<edge>^|[^-])\b\d+(?:\.\d+)?px\b/u.test(text);
  if (rawPx) {
    violations.push(
      `${path.relative(ROOT, fileName)}:${i + 1} ui-token: raw px value; use a spacing token`
    );
  }
};

const files = SCOPE_DIRS.flatMap((dir) => walk(path.join(ROOT, dir)));
const api = new API();
const program = api.createProgram(
  files.map((f) => ({ uri: pathToFileURL(f).href })),
  { noResolve: true, skipLibCheck: true, target: 99 }
);

for (const fileName of files) {
  const file = program.getSourceFile(fileName);
  if (file === undefined) {
    continue;
  }
  if (file.text.split("\n").length > MAX_LINES) {
    violations.push(
      `${path.relative(ROOT, fileName)} file-length: ${file.text.split("\n").length} lines (max ${MAX_LINES})`
    );
  }

  const visit = (node) => {
    checkTypes(file, node);
    checkFlow(file, node);
    checkAccess(file, node);
    if (is.isCallExpression(node)) {
      checkCall(file, node, fileName);
    }
    checkImports(file, node, fileName);
    checkUiLiteral(file, node, fileName);
    checkFunctionShape(file, node);
    node.forEachChild(visit);
  };
  file.forEachChild(visit);

  const lines = file.text.split("\n");
  for (const [i, text] of lines.entries()) {
    checkLine(fileName, i, text);
  }
}

if (violations.length > 0) {
  console.error(`ts-slop: ${violations.length} violation(s)`);
  for (const v of violations) {
    console.error(`  ${v}`);
  }
  process.exit(1);
}
console.log("ts-slop: clean");
