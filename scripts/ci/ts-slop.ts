// Anti-slop gate for the Effect v4 code (packages/** and apps/console/**).
// Console elements require their exact ui-* rule above the builder.
// Other violations require an inline marker carrying a
// written reason:
//
//   const x = Date.now() // slop: clock service lives behind this adapter
//
// Run: node scripts/ci/ts-slop.ts   (also part of `npm run lint`)
//
// The gate proves itself: scripts/ts-slop-fixtures holds one failing and
// one passing file per rule, and every run checks that the failing ones
// fail for their named rule and the passing ones pass. A rule without
// fixtures is a rule nobody can trust.
//
// Parses through the aliased typescript-api dep (TypeScript 7.1, whose
// package exposes the sync/ast JS API; the repo's own `typescript` stays
// 7.0.2 for compiling).
import path from "node:path";
import { pathToFileURL } from "node:url";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import type { PlatformError } from "effect";
import { Console, Data, Effect, FileSystem } from "effect";
import type { CallExpression, Node, SourceFile } from "typescript-api/ast";
import { SyntaxKind as K } from "typescript-api/ast";
import * as is from "typescript-api/ast/is";
import { API } from "typescript-api/sync";

import { primitiveInventory } from "../../apps/console/e2e/overview/primitive-inventory.ts";
import design from "../../packages/design/package.json" with { type: "json" };
import { checkConsolePattern } from "./console-patterns.ts";
import { isMain, setExitCode } from "./gate-cli.ts";

const rawColour =
  /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|hwb|lab|lch)\(/iu;
const ROOT = path.join(import.meta.dirname, "../..");
const SCOPE_DIRS = ["packages", "apps/console"];
const ESM_SCOPE_DIRS = ["apps", "examples", "scripts"];
const ESM_SUFFIX = /\.(?:ts|tsx|mjs|js)$/u;
const COMMON_JS =
  /(?:^|[^.\p{Alphabetic}\p{Decimal_Number}_])(?:require\(|module\.exports)/u;
const ignoredDirectory = (name: string) =>
  name === "node_modules" || name === "dist";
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

const isUiFile = (name: string) =>
  /[/\\]apps[/\\]console[/\\]web[/\\]/u.test(name);
const isDesignPkg = (name: string) =>
  /[/\\]packages[/\\]design[/\\]/u.test(name);
const isBoundary = (name: string) => BOUNDARY_FILE.test(path.basename(name));

const DECISION_KINDS = new Set<K>([
  K.IfStatement,
  K.ForStatement,
  K.ForOfStatement,
  K.ForInStatement,
  K.WhileStatement,
  K.DoStatement,
  K.CaseClause,
]);

const FUNCTION_KINDS = (node: Node) =>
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

interface Violation {
  readonly detail: string;
  readonly file: string;
  readonly line: number;
  readonly rule: string;
}

interface SourcePaths {
  readonly ts: string[];
  readonly css: string[];
}

const walk = Effect.fnUntraced(function* walk(
  dir: string,
  paths: SourcePaths,
  tsSuffix: RegExp
): Effect.fn.Return<void, PlatformError.PlatformError, FileSystem.FileSystem> {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(dir))) {
    return;
  }
  for (const entry of yield* fs.readDirectory(dir)) {
    if (ignoredDirectory(entry)) {
      continue;
    }
    const file = path.join(dir, entry);
    if ((yield* fs.stat(file)).type === "Directory") {
      yield* walk(file, paths, tsSuffix);
    } else if (tsSuffix.test(entry)) {
      paths.ts.push(file);
    } else if (entry.endsWith(".css")) {
      paths.css.push(file);
    }
  }
});

const walkCommonJs = Effect.fnUntraced(function* walkCommonJs(
  repo: string,
  dir: string,
  problems: string[]
): Effect.fn.Return<void, PlatformError.PlatformError, FileSystem.FileSystem> {
  const fs = yield* FileSystem.FileSystem;
  for (const entry of (yield* fs.readDirectory(dir)).toSorted()) {
    const file = path.join(dir, entry);
    const { type } = yield* fs.lstat(file);
    if (type === "Directory" && !ignoredDirectory(entry)) {
      yield* walkCommonJs(repo, file, problems);
    } else if (type === "File" && ESM_SUFFIX.test(entry)) {
      const lines = (yield* fs.readFileString(file)).split("\n");
      for (const [line, text] of lines.entries()) {
        if (COMMON_JS.test(text)) {
          problems.push(
            `${path.relative(repo, file)}:${line + 1} CommonJS found; the repo is ESM-only`
          );
        }
      }
    }
  }
});

export const checkEsmOnly = Effect.fnUntraced(function* checkEsmOnly(
  repo: string
) {
  const fs = yield* FileSystem.FileSystem;
  const problems: string[] = [];
  for (const entry of ESM_SCOPE_DIRS) {
    const dir = path.join(repo, entry);
    if (yield* fs.exists(dir)) {
      yield* walkCommonJs(repo, dir, problems);
    }
  }
  return problems;
});

const scanTypescript = (
  repo: string,
  tsPaths: readonly string[]
): Violation[] => {
  const found: Violation[] = [];
  const report = (
    fileName: string,
    file: SourceFile,
    node: Node,
    rule: string,
    detail: string
  ) => {
    const { line } = file.getLineAndCharacterOfPosition(node.getStart());
    const lines = file.text.split("\n");
    const markedHere = SLOP.test(lines[line] ?? "");
    const markedAbove = line > 0 && SLOP.test(lines[line - 1] ?? "");
    if (markedHere || markedAbove) {
      return;
    }
    found.push({
      detail,
      file: path.relative(repo, fileName),
      line: line + 1,
      rule,
    });
  };

  using api = new API();
  using program = api.createProgram(
    tsPaths.map((f) => ({ uri: pathToFileURL(f).href })),
    { noResolve: true, skipLibCheck: true, target: 99 }
  );

  const checkTypes = (file: SourceFile, node: Node) => {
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

  const checkFlow = (file: SourceFile, node: Node) => {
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

  const checkAccess = (file: SourceFile, node: Node) => {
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
  const checkClamp = (file: SourceFile, node: CallExpression) => {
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

  const checkIdentifierCall = (file: SourceFile, node: Node, name: string) => {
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

  const checkMethodCall = (
    file: SourceFile,
    node: Node,
    lhs: string,
    name: string,
    fileName: string
  ) => {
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

  const checkCall = (
    file: SourceFile,
    node: CallExpression,
    fileName: string
  ) => {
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

  const checkImports = (file: SourceFile, node: Node, fileName: string) => {
    if (
      !is.isImportDeclaration(node) ||
      !is.isStringLiteral(node.moduleSpecifier)
    ) {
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

  const checkUiLiteral = (file: SourceFile, node: Node, fileName: string) => {
    if (!("text" in node) || typeof node.text !== "string") {
      return;
    }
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

  const checkFunctionShape = (file: SourceFile, node: Node) => {
    if (!FUNCTION_KINDS(node)) {
      return;
    }
    let complexity = 0;
    const count = (n: Node) => {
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

  const checkLine = (fileName: string, i: number, text: string) => {
    if (SLOP.test(text)) {
      return;
    }
    if (/@ts-ignore|@ts-expect-error/u.test(text)) {
      found.push({
        detail: "fix the type error, or write a slop reason",
        file: path.relative(repo, fileName),
        line: i + 1,
        rule: "no-suppression",
      });
    }
    if (/\bconsole\.(?:log|error|warn|info|debug)\(/u.test(text)) {
      found.push({
        detail: "use the Logger service",
        file: path.relative(repo, fileName),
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
        file: path.relative(repo, fileName),
        line: i + 1,
        rule: "ui-token",
      });
    }
  };

  for (const fileName of tsPaths) {
    const file = program.getSourceFile(fileName);
    if (file === undefined) {
      continue;
    }
    if (file.text.split("\n").length > MAX_LINES) {
      found.push({
        detail: `${file.text.split("\n").length} lines (max ${MAX_LINES})`,
        file: path.relative(repo, fileName),
        line: 1,
        rule: "file-length",
      });
    }

    const ancestors: Node[] = [];
    const checkUI = isUiFile(fileName);
    const lines = file.text.split("\n");
    const flag = (node: Node, rule: string, detail: string) => {
      const { line } = file.getLineAndCharacterOfPosition(node.getStart());
      const marker = `// ${rule}: `;
      const previous = lines[line - 1]?.trim() ?? "";
      if (previous.startsWith(marker) && previous.slice(marker.length).trim()) {
        return;
      }
      found.push({
        detail,
        file: path.relative(repo, fileName),
        line: line + 1,
        rule,
      });
    };
    const visit = (node: Node) => {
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
      checkLine(fileName, i, text);
    }
  }

  return found;
};

const scanCss = Effect.fnUntraced(function* scanCss(
  repo: string,
  cssPaths: readonly string[]
) {
  const fs = yield* FileSystem.FileSystem;
  const found: Violation[] = [];
  // Raw values in stylesheets: the design package owns every literal;
  // colour values live only in the token file itself.
  for (const fileName of cssPaths) {
    const text = yield* fs.readFileString(fileName);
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
          file: path.relative(repo, fileName),
          line: i + 1,
          rule: "ui-token",
        });
      }
      if (/\b\d+(?:\.\d+)?px\b/u.test(line) && !inDesign) {
        found.push({
          detail: "raw px value; use a spacing token",
          file: path.relative(repo, fileName),
          line: i + 1,
          rule: "ui-token",
        });
      }
    }
  }

  return found;
});

class SlopScanFailure extends Data.TaggedError("SlopScanFailure")<{
  readonly cause: unknown;
  readonly message: string;
}> {}

export const scanSlop = Effect.fnUntraced(function* scanSlop(
  repo: string,
  paths: SourcePaths
) {
  const typescript = yield* Effect.try({
    catch: (cause) =>
      new SlopScanFailure({
        cause,
        message: `could not scan TypeScript in ${repo}`,
      }),
    try: () => (paths.ts.length === 0 ? [] : scanTypescript(repo, paths.ts)),
  });
  const css = yield* scanCss(repo, paths.css);
  return [...typescript, ...css];
});

const checkFixtures = Effect.fnUntraced(function* checkFixtures(repo: string) {
  const fs = yield* FileSystem.FileSystem;
  const fixtureDir = path.join(repo, "scripts/ts-slop-fixtures");
  const failingDir = path.join(fixtureDir, "failing");
  const passingDir = path.join(fixtureDir, "passing");
  if (!(yield* fs.exists(failingDir)) || !(yield* fs.exists(passingDir))) {
    return ["fixture set missing: scripts/ts-slop-fixtures"];
  }

  const bad: SourcePaths = { css: [], ts: [] };
  const good: SourcePaths = { css: [], ts: [] };
  yield* walk(failingDir, bad, /\.ts$/u);
  yield* walk(passingDir, good, /\.ts$/u);
  const { css: badCss, ts: failing } = bad;
  const { css: goodCss, ts: passing } = good;
  const failingFound = yield* scanSlop(repo, bad);
  const passingFound = yield* scanSlop(repo, good);
  const fixtureFailures: string[] = [];
  const fixturePass: string[] = [];
  for (const css of badCss) {
    if (
      !failingFound.some(
        (v) => v.file === path.relative(repo, css) && v.rule === "ui-token"
      )
    ) {
      fixtureFailures.push(`${path.relative(repo, css)}: expected ui-token`);
    }
  }

  const covered = new Set<string>();
  for (const fileName of failing) {
    // The rule a failing fixture exercises rides in its header:
    //   // rule: no-date-now
    const text = yield* fs.readFileString(fileName);
    const named = /^\/\/\s*rule:\s*(?<rule>[\w-]+)$/mu.exec(text)?.groups?.rule;
    if (named === undefined) {
      fixtureFailures.push(
        `${path.relative(repo, fileName)}: no "// rule:" header`
      );
      continue;
    }
    covered.add(named);
    const hit = failingFound.some(
      (v) => v.file === path.relative(repo, fileName) && v.rule === named
    );
    if (!hit) {
      fixtureFailures.push(
        `${path.relative(repo, fileName)}: expected ${named}, not raised`
      );
    }
  }
  for (const fileName of [...passing, ...goodCss]) {
    const hit = passingFound.filter(
      (v) => v.file === path.relative(repo, fileName)
    );
    if (hit.length > 0) {
      fixturePass.push(
        `${path.relative(repo, fileName)}: expected clean, raised ${hit.map((v) => v.rule).join(", ")}`
      );
    }
  }
  for (const rule of RULES) {
    if (!covered.has(rule)) {
      fixtureFailures.push(`missing failing fixture for rule: ${rule}`);
    }
  }
  return [...fixtureFailures, ...fixturePass];
});

export const checkSlop = Effect.fnUntraced(function* checkSlop(repo: string) {
  const files: SourcePaths = { css: [], ts: [] };
  for (const dir of SCOPE_DIRS) {
    yield* walk(path.join(repo, dir), files, /\.(?:ts|tsx)$/u);
  }
  const fixtures = yield* checkFixtures(repo);
  const unclassified = Object.keys(design.exports).filter(
    (key) =>
      !primitiveInventory.some(
        (entry) => entry.exportPath === key && entry.kind !== "missing-example"
      )
  );
  const violations = yield* scanSlop(repo, files);
  const commonJs = yield* checkEsmOnly(repo);
  return [
    ...unclassified.map(
      (key) => `Classify design export ${key} in the Console gallery inventory`
    ),
    ...fixtures,
    ...violations.map(
      (entry) => `${entry.file}:${entry.line} ${entry.rule}: ${entry.detail}`
    ),
    ...commonJs,
  ];
});

if (isMain(import.meta.url)) {
  NodeRuntime.runMain(
    checkSlop(ROOT).pipe(
      Effect.flatMap((problems) =>
        Effect.gen(function* report() {
          if (problems.length === 0) {
            yield* Console.log("ts-slop: clean (fixtures verified)");
            return;
          }
          yield* Console.error(`ts-slop: ${problems.length} violation(s)`);
          for (const problem of problems) {
            yield* Console.error(`  ${problem}`);
          }
          yield* setExitCode(1);
        })
      ),
      Effect.provide(NodeServices.layer)
    )
  );
}
