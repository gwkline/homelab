#!/usr/bin/env node
// Anti-slop gate for the Effect v4 code (packages/** and apps/console/**).
// Every rule here exists because a worker (or I) produced the failure it
// bans. Console elements require their exact ui-* rule above the builder.
// Other violations require an inline marker carrying a
// written reason:
//
//   const x = Date.now() // slop: clock service lives behind this adapter
//
// Run: node scripts/ts-slop.mjs   (also part of `npm run lint`)
//
// The gate proves itself: scripts/ts-slop-fixtures holds one failing and
// one passing file per rule, and every run checks that the failing ones
// fail for their named rule and the passing ones pass. A rule without
// fixtures is a rule nobody can trust.
//
// Parses through the aliased typescript-api dep (TypeScript 7.1, whose
// package exposes the sync/ast JS API; the repo's own `typescript` stays
// 7.0.2 for compiling).
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { SyntaxKind as K } from "typescript-api/ast";
import * as is from "typescript-api/ast/is";
import { API } from "typescript-api/sync";

import { primitiveInventory } from "../apps/console/e2e/overview/primitive-inventory.ts";
import design from "../packages/design/package.json" with { type: "json" };
import { checkConsolePattern } from "./console-patterns.mjs";

const rawColour =
  /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|hwb|lab|lch)\(/iu;
const ROOT = path.join(import.meta.dirname, "..");
const SCOPE_DIRS = ["packages", "apps/console"];
const MAX_LINES = 300;
const MAX_COMPLEXITY = 15;
// Raw JSON reaching past the edge belongs in a file whose whole job is
// decoding: decode.ts at a package boundary.
const BOUNDARY_FILE = /(?<edge>^|[-.])decode\.ts$/u;
const ENTRY =
  /(?<root>^|[/\\])(?:main|dev|entry[.]client|entry[.]server|serve)[.]ts$/u;
const SLOP = /\/\/\s*slop:\s*\S|\/\*\s*slop:\s*\S/u;
// Fixture-shaped code legitimately bounds generated values; a reading
// from a real boundary may never be clamped into plausibility.
const FIXTURE_FILE =
  /(?:[\\/]fake(?:[._-][\\/]|\.ts$)|[\\/]fixtures[\\/]|[\\/]kind[\\/])/u;

const isUiFile = (name) => /[/\\]apps[/\\]console[/\\]web[/\\]/u.test(name);
const isDesignPkg = (name) => /[/\\]packages[/\\]design[/\\]/u.test(name);
const isBoundary = (name) => BOUNDARY_FILE.test(path.basename(name));

const DECISION_KINDS = new Set([
  K.IfStatement,
  K.ForStatement,
  K.ForOfStatement,
  K.ForInStatement,
  K.WhileStatement,
  K.DoStatement,
  K.CaseClause,
]);

const FUNCTION_KINDS = (node) =>
  is.isFunctionDeclaration(node) ||
  is.isArrowFunction(node) ||
  is.isMethodDeclaration(node) ||
  is.isFunctionExpression(node);

const RULES = [
  "no-any",
  "no-assertion",
  "no-non-null-assertion",
  "no-throw",
  "no-try-catch",
  "no-default-export",
  "no-process-env",
  "no-fetch",
  "no-set-timeout",
  "no-date-now",
  "no-math-random",
  "no-effect-run",
  "no-json-parse",
  "no-sync-decode",
  "no-suppression",
  "no-console",
  "no-clamp",
  "boundary",
  "ui-heading",
  "ui-button",
  "ui-field",
  "ui-table",
  "ui-status",
  "ui-token",
  "complexity",
  "file-length",
];

const walk = (dir, suffix) => {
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
      out.push(...walk(filePath, suffix));
    } else if (suffix.test(entry)) {
      out.push(filePath);
    }
  }
  return out;
};

// Scans one set of files and returns violations as
// { file, line, rule, detail } records. Pure: callers decide what a
// violation means (repo scan: any is a failure; fixture scan: the
// named rule must appear).
const scan = (tsPaths, cssPaths) => {
  const found = [];
  const report = (fileName, file, node, rule, detail) => {
    const { line } = file.getLineAndCharacterOfPosition(node.getStart());
    const lines = file.text.split("\n");
    const markedHere = SLOP.test(lines[line] ?? "");
    const markedAbove = line > 0 && SLOP.test(lines[line - 1] ?? "");
    if (markedHere || markedAbove) {
      return;
    }
    found.push({
      detail,
      file: path.relative(ROOT, fileName),
      line: line + 1,
      rule,
    });
  };

  const api = new API();
  const program = api.createProgram(
    tsPaths.map((f) => ({ uri: pathToFileURL(f).href })),
    { noResolve: true, skipLibCheck: true, target: 99 }
  );

  const checkTypes = (file, node) => {
    if (node.kind === K.AnyKeyword) {
      report(
        file.fileName,
        file,
        node,
        "no-any",
        "the any type; use unknown or a schema"
      );
    }
    if (is.isAsExpression(node) && node.type.getText(file) !== "const") {
      report(
        file.fileName,
        file,
        node,
        "no-assertion",
        "type assertion; let the types carry it"
      );
    }
    if (is.isNonNullExpression(node)) {
      report(
        file.fileName,
        file,
        node,
        "no-non-null-assertion",
        "handle the missing case instead"
      );
    }
  };

  const checkFlow = (file, node) => {
    if (is.isThrowStatement(node)) {
      report(
        file.fileName,
        file,
        node,
        "no-throw",
        "fail through the Effect error channel"
      );
    }
    if (is.isTryStatement(node)) {
      report(
        file.fileName,
        file,
        node,
        "no-try-catch",
        "adapter edges only, with a written reason"
      );
    }
    if (is.isExportAssignment(node)) {
      report(
        file.fileName,
        file,
        node,
        "no-default-export",
        "name what you export"
      );
    }
  };

  const checkAccess = (file, node) => {
    const reachesEnv =
      is.isPropertyAccessExpression(node) &&
      is.isIdentifier(node.expression) &&
      node.expression.text === "process" &&
      node.name.text === "env";
    if (reachesEnv) {
      report(
        file.fileName,
        file,
        node,
        "no-process-env",
        "configuration comes through Config"
      );
    }
  };

  // A clamp is Math.min or Math.max with a bare number for an argument.
  // In fixture-shaped code bounds are the point; against a real reading
  // a clamp invents a number that was never measured.
  const checkClamp = (file, node) => {
    const callee = node.expression;
    if (
      !is.isPropertyAccessExpression(callee) ||
      !is.isIdentifier(callee.expression) ||
      callee.expression.text !== "Math" ||
      (callee.name.text !== "min" && callee.name.text !== "max")
    ) {
      return;
    }
    if (FIXTURE_FILE.test(file.fileName)) {
      return;
    }
    const hasLiteralBound = node.arguments.some(
      (argument) => is.isNumericLiteral(argument) && argument.text !== "0"
    );
    if (hasLiteralBound) {
      report(
        file.fileName,
        file,
        node,
        "no-clamp",
        "a reading is never clamped into plausibility; surface the real value or an issue"
      );
    }
  };

  const checkIdentifierCall = (file, node, name) => {
    if (name === "fetch") {
      report(
        file.fileName,
        file,
        node,
        "no-fetch",
        "use an HttpClient service, never global fetch"
      );
    }
    if (name === "setTimeout" || name === "setInterval") {
      report(
        file.fileName,
        file,
        node,
        "no-set-timeout",
        "use Effect.sleep or Schedule"
      );
    }
  };

  const checkMethodCall = (file, node, lhs, name, fileName) => {
    if (lhs === "Date" && (name === "now" || name === "parse")) {
      report(file.fileName, file, node, "no-date-now", "use the Clock service");
    }
    if (lhs === "Math" && name === "random") {
      report(
        file.fileName,
        file,
        node,
        "no-math-random",
        "use the Random service"
      );
    }
    if (
      lhs === "Effect" &&
      /^run(?:Fork|Promise|PromiseExit|Sync|SyncExit|Callback)/u.test(name) &&
      !ENTRY.test(fileName)
    ) {
      report(file.fileName, file, node, "no-effect-run", "entry points only");
    }
    if (lhs === "JSON" && name === "parse" && !isBoundary(fileName)) {
      report(
        file.fileName,
        file,
        node,
        "no-json-parse",
        "raw JSON belongs in a decode.ts boundary with a Schema"
      );
    }
    if (
      lhs === "Schema" &&
      (name === "decodeUnknownSync" || name === "decodeSync") &&
      !isBoundary(fileName)
    ) {
      report(
        file.fileName,
        file,
        node,
        "no-sync-decode",
        "decode in the error channel (decodeUnknownEffect) in a decode.ts boundary"
      );
    }
  };

  const checkCall = (file, node, fileName) => {
    const callee = node.expression;
    if (is.isIdentifier(callee)) {
      checkIdentifierCall(file, node, callee.text);
    } else if (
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
    checkClamp(file, node);
  };

  const checkImports = (file, node, fileName) => {
    if (!is.isImportDeclaration(node)) {
      return;
    }
    const spec = node.moduleSpecifier.text;
    if (isUiFile(fileName) && /[/\\]server[/\\]/u.test(spec)) {
      report(
        file.fileName,
        file,
        node,
        "boundary",
        "the web app must not import server code"
      );
    }
    const escapesDesign =
      isDesignPkg(fileName) &&
      spec.startsWith(".") &&
      !isDesignPkg(path.join(fileName, "..", spec));
    if (escapesDesign) {
      report(
        file.fileName,
        file,
        node,
        "boundary",
        "the design package imports app code"
      );
    }
  };

  const checkUiLiteral = (file, node, fileName) => {
    const rawColor =
      (is.isStringLiteral(node) ||
        node.kind === K.NoSubstitutionTemplateLiteral ||
        node.kind === K.TemplateHead ||
        node.kind === K.TemplateMiddle ||
        node.kind === K.TemplateTail) &&
      isUiFile(fileName) &&
      !isDesignPkg(fileName) &&
      rawColour.test(node.text);
    if (rawColor) {
      report(
        file.fileName,
        file,
        node,
        "ui-token",
        `raw colour ${node.text}; use a design token`
      );
    }
  };

  const checkFunctionShape = (file, node) => {
    if (!FUNCTION_KINDS(node)) {
      return;
    }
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
    if (complexity <= MAX_COMPLEXITY) {
      return;
    }
    report(
      file.fileName,
      file,
      node,
      "complexity",
      `${complexity} decision points (max ${MAX_COMPLEXITY})`
    );
  };

  const checkLine = (fileName, file, i, text) => {
    if (SLOP.test(text)) {
      return;
    }
    if (/@ts-ignore|@ts-expect-error/u.test(text)) {
      found.push({
        detail: "fix the type error, or write a slop reason",
        file: path.relative(ROOT, fileName),
        line: i + 1,
        rule: "no-suppression",
      });
    }
    if (/\bconsole\.(?:log|error|warn|info|debug)\(/u.test(text)) {
      found.push({
        detail: "use the Logger service",
        file: path.relative(ROOT, fileName),
        line: i + 1,
        rule: "no-console",
      });
    }
    const rawPx =
      isUiFile(fileName) &&
      !isDesignPkg(fileName) &&
      /(?<edge>^|[^-])\b\d+(?:\.\d+)?px\b/u.test(text);
    if (rawPx) {
      found.push({
        detail: "raw px value; use a spacing token",
        file: path.relative(ROOT, fileName),
        line: i + 1,
        rule: "ui-token",
      });
    }
    void file;
  };

  for (const fileName of tsPaths) {
    const file = program.getSourceFile(fileName);
    if (file === undefined) {
      continue;
    }
    if (file.text.split("\n").length > MAX_LINES) {
      found.push({
        detail: `${file.text.split("\n").length} lines (max ${MAX_LINES})`,
        file: path.relative(ROOT, fileName),
        line: 1,
        rule: "file-length",
      });
    }

    const ancestors = [];
    const checkUI = isUiFile(fileName);
    const lines = file.text.split("\n");
    const flag = (node, rule, detail) => {
      const { line } = file.getLineAndCharacterOfPosition(node.getStart());
      const marker = `// ${rule}: `;
      const previous = lines[line - 1]?.trim() ?? "";
      if (previous.startsWith(marker) && previous.slice(marker.length).trim()) {
        return;
      }
      found.push({
        detail,
        file: path.relative(ROOT, fileName),
        line: line + 1,
        rule,
      });
    };
    const visit = (node) => {
      if (checkUI) {
        checkConsolePattern(node, ancestors, flag);
      }
      checkTypes(file, node);
      checkFlow(file, node);
      checkAccess(file, node);
      if (is.isCallExpression(node)) {
        checkCall(file, node, fileName);
      }
      checkImports(file, node, fileName);
      checkUiLiteral(file, node, fileName);
      checkFunctionShape(file, node);
      ancestors.push(node);
      node.forEachChild(visit);
      ancestors.pop();
    };
    file.forEachChild(visit);

    for (const [i, text] of lines.entries()) {
      checkLine(fileName, file, i, text);
    }
  }

  // Raw values in stylesheets: the design package owns every literal;
  // colour values live only in the token file itself.
  for (const fileName of cssPaths) {
    const text = readFileSync(fileName, "utf-8");
    const isTokenFile = fileName.endsWith("tokens.css");
    const inDesign = isDesignPkg(fileName);
    const lines = text.split("\n");
    for (const [i, line] of lines.entries()) {
      const markedAbove = i > 0 && SLOP.test(lines[i - 1] ?? "");
      if (SLOP.test(line) || markedAbove) {
        continue;
      }
      if (rawColour.test(line) && !isTokenFile) {
        found.push({
          detail: "raw colour outside tokens.css",
          file: path.relative(ROOT, fileName),
          line: i + 1,
          rule: "ui-token",
        });
      }
      if (/\b\d+(?:\.\d+)?px\b/u.test(line) && !inDesign) {
        found.push({
          detail: "raw px value; use a spacing token",
          file: path.relative(ROOT, fileName),
          line: i + 1,
          rule: "ui-token",
        });
      }
    }
  }

  return found;
};

const repoFiles = SCOPE_DIRS.flatMap((dir) =>
  walk(path.join(ROOT, dir), /\.(?:ts|tsx)$/u)
);
const repoCss = SCOPE_DIRS.flatMap((dir) =>
  walk(path.join(ROOT, dir), /\.css$/u)
);

// The gate proves itself against the fixture set before judging the
// repo: every rule has one file that must fail with that rule and one
// that must pass.
const fixtureDir = path.join(ROOT, "scripts/ts-slop-fixtures");
const failingDir = path.join(fixtureDir, "failing");
const passingDir = path.join(fixtureDir, "passing");
const fixtureFailures = [];
const fixturePass = [];

if (existsSync(failingDir) && existsSync(passingDir)) {
  const failing = walk(failingDir, /\.ts$/u);
  const passing = walk(passingDir, /\.ts$/u);
  const badCss = walk(failingDir, /\.css$/u);
  const goodCss = walk(passingDir, /\.css$/u);
  const failingFound = scan(failing, badCss);
  const passingFound = scan(passing, goodCss);
  for (const css of badCss) {
    if (
      !failingFound.some(
        (v) => v.file === path.relative(ROOT, css) && v.rule === "ui-token"
      )
    ) {
      fixtureFailures.push(`${path.relative(ROOT, css)}: expected ui-token`);
    }
  }

  for (const fileName of failing) {
    // The rule a failing fixture exercises rides in its header:
    //   // rule: no-date-now
    const text = readFileSync(fileName, "utf-8");
    const named = /^\/\/\s*rule:\s*(?<rule>[\w-]+)$/mu.exec(text)?.groups?.rule;
    if (named === undefined) {
      fixtureFailures.push(
        `${path.relative(ROOT, fileName)}: no "// rule:" header`
      );
      continue;
    }
    const hit = failingFound.some(
      (v) => v.file === path.relative(ROOT, fileName) && v.rule === named
    );
    if (!hit) {
      fixtureFailures.push(
        `${path.relative(ROOT, fileName)}: expected ${named}, not raised`
      );
    }
  }
  for (const fileName of [...passing, ...goodCss]) {
    const hit = passingFound.filter(
      (v) => v.file === path.relative(ROOT, fileName)
    );
    if (hit.length > 0) {
      fixturePass.push(
        `${path.relative(ROOT, fileName)}: expected clean, raised ${hit.map((v) => v.rule).join(", ")}`
      );
    }
  }
  const covered = new Set(
    walk(failingDir, /\.ts$/u).flatMap((f) => {
      const named = /^\/\/\s*rule:\s*(?<rule>[\w-]+)$/mu.exec(
        readFileSync(f, "utf-8")
      )?.groups?.rule;
      return named === undefined ? [] : [named];
    })
  );
  for (const rule of RULES) {
    if (!covered.has(rule)) {
      fixtureFailures.push(`missing failing fixture for rule: ${rule}`);
    }
  }
} else {
  fixtureFailures.push("fixture set missing: scripts/ts-slop-fixtures");
}

const unclassified = Object.keys(design.exports).filter(
  (key) =>
    !primitiveInventory.some(
      (entry) => entry.exportPath === key && entry.kind !== "missing-example"
    )
);
const violations = scan(repoFiles, repoCss);
const problems = [
  ...unclassified.map(
    (key) => `Classify design export ${key} in the Console gallery inventory`
  ),
  ...fixtureFailures,
  ...fixturePass,
  ...violations.map((v) => `${v.file}:${v.line} ${v.rule}: ${v.detail}`),
];

if (problems.length > 0) {
  console.error(`ts-slop: ${problems.length} violation(s)`);
  for (const p of problems) {
    console.error(`  ${p}`);
  }
  process.exit(1);
}
console.log("ts-slop: clean (fixtures verified)");
