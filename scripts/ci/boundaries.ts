import path from "node:path";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import type { PlatformError } from "effect";
import { Console, Data, Effect, FileSystem } from "effect";
import type { Node } from "typescript-api/ast";
import { SyntaxKind as K } from "typescript-api/ast";
import * as is from "typescript-api/ast/is";
import { API } from "typescript-api/sync";

import { isMain, setExitCode } from "./gate-cli.ts";

const root = path.join(import.meta.dirname, "../..");

// What each module may import, beyond node: builtins, "effect" itself
// and its own files. Anything unlisted is forbidden.
const ALLOWED: Readonly<Record<string, readonly string[]>> = {
  "apps/console/e2e": [],
  "apps/console/server": [
    "@homelab/api",
    "@homelab/domain",
    "@homelab/github",
    "@homelab/k8s",
    "@homelab/loki",
    "@homelab/model-factory",
    "@homelab/personal-tasks",
    "@homelab/personal-tracker",
    "@homelab/pg",
    "@homelab/telemetry",
    "@homelab/victoriametrics",
  ],
  "apps/console/web": [
    "@homelab/api",
    "@homelab/design",
    "@homelab/domain",
    "@homelab/personal-tasks/types",
    "@homelab/personal-tracker/types",
  ],
  "apps/knowledge": ["@homelab/domain", "@homelab/pg", "@homelab/process"],
  "apps/knowledge-embedder": ["@homelab/domain"],
  "packages/api": ["@homelab/domain"],
  "packages/config": [],
  "packages/design": ["@homelab/domain", "@homelab/api"],
  "packages/domain": [],
  // The fixtures package is a test and dev boundary, not a runtime
  // one: its servers exist to be exercised by the real clients, so it
  // may depend on them in its tests. No client depends on fixtures, so
  // the direction stays one-way and cycle-free. The Kind walk uses Process
  // to invoke kubectl and check the generated seed against git.
  "packages/fixtures": [
    "@homelab/domain",
    "@homelab/github",
    "@homelab/k8s",
    "@homelab/process",
    "@homelab/victoriametrics",
  ],
  "packages/github": ["@homelab/domain"],
  "packages/k8s": ["@homelab/domain"],
  "packages/loki": ["@homelab/domain"],
  "packages/pg": [],
  "packages/process": [],
  "packages/telemetry": [],
  "packages/victoriametrics": ["@homelab/domain"],
};

const builtin = (spec: string) =>
  spec.startsWith("node:") ||
  spec.startsWith("effect/") ||
  spec === "effect" ||
  spec.startsWith("typescript");

// The module a source path belongs to: the first two segments for
// apps (app/side), the first for packages. `tree` is the scan root, so
// the fixture tree under scripts/ resolves the same way the repo does.
const moduleOf = (tree: string, file: string) => {
  const rel = path.relative(tree, file);
  const parts = rel.split(path.sep);
  // The console has sides (web, server, e2e) with different rules; the
  // other apps are whole modules.
  if (parts[0] === "apps" && parts[1] === "console") {
    return `apps/console/${parts[2]}`;
  }
  if (parts[0] === "apps" || parts[0] === "packages") {
    return `${parts[0]}/${parts[1]}`;
  }
  return parts[0] ?? "";
};

const walk = Effect.fnUntraced(function* walk(
  dir: string,
  out: string[]
): Effect.fn.Return<void, PlatformError.PlatformError, FileSystem.FileSystem> {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(dir))) {
    return;
  }
  for (const entry of yield* fs.readDirectory(dir)) {
    if (
      entry === "node_modules" ||
      entry === "dist" ||
      entry === ".generated"
    ) {
      continue;
    }
    const file = path.join(dir, entry);
    if ((yield* fs.stat(file)).type === "Directory") {
      yield* walk(file, out);
    } else if (/\.m?[jt]sx?$/u.test(entry)) {
      out.push(file);
    }
  }
});

const readImports = (api: API, file: string): string[] => {
  using retained = api.createSourceFileFromFile(file);
  const imports: string[] = [];
  const visit = (node: Node) => {
    if (
      (is.isImportDeclaration(node) || is.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      is.isStringLiteral(node.moduleSpecifier)
    ) {
      imports.push(node.moduleSpecifier.text);
    } else if (
      is.isCallExpression(node) &&
      node.expression.kind === K.ImportKeyword
    ) {
      const [specifier] = node.arguments;
      if (
        node.arguments.length === 1 &&
        specifier &&
        is.isStringLiteral(specifier)
      ) {
        imports.push(specifier.text);
      }
    }
    node.forEachChild(visit);
  };
  retained.sourceFile.forEachChild(visit);
  return imports;
};

const violation = (
  tree: string,
  file: string,
  owner: string,
  allowed: readonly string[],
  spec: string
): string | undefined => {
  if (builtin(spec)) {
    return undefined;
  }
  if (spec.startsWith(".")) {
    const resolved = path.resolve(path.dirname(file), spec);
    const ownerRoot = path.join(tree, owner);
    if (!resolved.startsWith(ownerRoot + path.sep)) {
      return `relative import escapes ${owner}: ${spec}`;
    }
    return undefined;
  }
  const self = `@homelab/${owner.split("/")[1]}`;
  if (
    allowed.some(
      (dependency) => spec === dependency || spec.startsWith(`${dependency}/`)
    ) ||
    spec === self ||
    spec.startsWith(`${self}/`)
  ) {
    return undefined;
  }
  if (spec.startsWith("@homelab/")) {
    return `${owner} imports ${spec}, which its module does not allow`;
  }
  return undefined;
};

class BoundaryScanFailure extends Data.TaggedError("BoundaryScanFailure")<{
  readonly cause: unknown;
  readonly message: string;
}> {}

const scanFiles = (repo: string, tree: string, files: readonly string[]) =>
  Effect.try({
    catch: (cause) =>
      new BoundaryScanFailure({ cause, message: `could not scan ${tree}` }),
    try: () => {
      using api = new API();
      const found: { readonly file: string; readonly detail: string }[] = [];
      for (const file of files) {
        const owner = moduleOf(tree, file);
        const allowed = ALLOWED[owner];
        if (allowed === undefined) {
          continue;
        }
        for (const spec of readImports(api, file)) {
          const detail = violation(tree, file, owner, allowed, spec);
          if (detail !== undefined) {
            found.push({ detail, file: path.relative(repo, file) });
          }
        }
      }
      return found;
    },
  });

const checkFixtures = Effect.fnUntraced(function* checkFixtures(repo: string) {
  const fs = yield* FileSystem.FileSystem;
  const tree = path.join(repo, "scripts/boundaries-fixtures");
  if (!(yield* fs.exists(tree))) {
    return ["fixture set missing: scripts/boundaries-fixtures"];
  }

  const files: string[] = [];
  yield* walk(tree, files);
  const expected: { readonly file: string; readonly why: string }[] = [];
  for (const file of files) {
    const text = yield* fs.readFileString(file);
    for (const marker of text.matchAll(/^\/\/\s*violation:\s*(?<why>.+)$/gmu)) {
      const why = marker.groups?.why;
      if (why !== undefined) {
        expected.push({ file: path.relative(repo, file), why });
      }
    }
  }

  const caught = yield* scanFiles(repo, tree, files);
  const problems: string[] = [];
  for (const want of expected) {
    if (!caught.some((entry) => entry.file === want.file)) {
      problems.push(`fixture not caught: ${want.file} (${want.why})`);
    }
  }
  for (const entry of caught) {
    if (!expected.some((want) => want.file === entry.file)) {
      problems.push(
        `unexpected fixture violation: ${entry.file}: ${entry.detail}`
      );
    }
  }
  return problems;
});

export const checkBoundaries = Effect.fnUntraced(function* checkBoundaries(
  repo: string
) {
  const problems = yield* checkFixtures(repo);
  const files: string[] = [];
  yield* walk(repo, files);
  const found = yield* scanFiles(repo, repo, files);
  return [
    ...problems,
    ...found.map(({ file, detail }) => `${file}: boundary: ${detail}`),
  ];
});

if (isMain(import.meta.url)) {
  NodeRuntime.runMain(
    checkBoundaries(root).pipe(
      Effect.flatMap((problems) =>
        Effect.gen(function* report() {
          if (problems.length === 0) {
            yield* Console.log("boundaries: clean (fixtures verified)");
            return;
          }
          yield* Console.error(`boundaries: ${problems.length} problem(s)`);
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
