#!/usr/bin/env node
// Package boundary gate (SP-04): the allowed dependency directions in
// docs/console/architecture.md, checked mechanically. A violation is
// legal nowhere; if a task needs a direction that is not listed, the
// task stops and the lead decides.
//
// Run: node scripts/boundaries.mjs   (also part of scripts/verify.sh)
//
// Like ts-slop, the gate proves itself: scripts/boundaries-fixtures
// holds deliberate violations, and every run checks that each one is
// caught before judging the repo.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import { SyntaxKind as K } from "typescript-api/ast";
import * as is from "typescript-api/ast/is";
import { API } from "typescript-api/sync";

const ROOT = path.join(import.meta.dirname, "..");

// What each module may import, beyond node: builtins, "effect" itself
// and its own files. Anything unlisted is forbidden.
const ALLOWED = {
  "apps/console/e2e": [],
  "apps/console/server": [
    "@homelab/api",
    "@homelab/domain",
    "@homelab/github",
    "@homelab/k8s",
    "@homelab/loki",
    "@homelab/telemetry",
    "@homelab/victoriametrics",
  ],
  "apps/console/web": ["@homelab/api", "@homelab/design", "@homelab/domain"],
  "apps/factory": [
    "@homelab/factory-core",
    "@homelab/domain",
    "@homelab/process",
  ],
  "apps/knowledge": ["@homelab/domain", "@homelab/pg", "@homelab/process"],
  "apps/knowledge-embedder": ["@homelab/domain"],
  "packages/api": ["@homelab/domain"],
  "packages/config": [],
  "packages/design": ["@homelab/domain", "@homelab/api"],
  "packages/domain": [],
  "packages/factory-core": ["@homelab/domain", "@homelab/github"],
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

const builtin = (spec) =>
  spec.startsWith("node:") ||
  spec.startsWith("effect/") ||
  spec === "effect" ||
  spec.startsWith("typescript");

// The module a source path belongs to: the first two segments for
// apps (app/side), the first for packages. `tree` is the scan root, so
// the fixture tree under scripts/ resolves the same way the repo does.
const moduleOf = (tree, file) => {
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
  return parts[0];
};

const walk = (dir, out = []) => {
  if (!existsSync(dir)) {
    return out;
  }
  for (const entry of readdirSync(dir)) {
    if (
      entry === "node_modules" ||
      entry === "dist" ||
      entry === ".generated"
    ) {
      continue;
    }
    const filePath = path.join(dir, entry);
    if (statSync(filePath).isDirectory()) {
      walk(filePath, out);
    } else if (/\.m?[jt]sx?$/u.test(entry)) {
      out.push(filePath);
    }
  }
  return out;
};

// Scans one tree and returns violations as records. Pure: the repo
// scan and the fixture self-test share it.
const scan = async (tree) => {
  const found = [];
  const files = walk(tree).filter((f) => moduleOf(tree, f) in ALLOWED);
  const api = new API();
  const records = await Promise.all(
    files.map(async (file) => {
      const owner = moduleOf(tree, file);
      const allowed = ALLOWED[owner];
      const imports = [];
      const visit = (node) => {
        if (
          (is.isImportDeclaration(node) || is.isExportDeclaration(node)) &&
          node.moduleSpecifier &&
          is.isStringLiteral(node.moduleSpecifier)
        ) {
          imports.push(node.moduleSpecifier.text);
        } else if (
          is.isCallExpression(node) &&
          node.expression.kind === K.ImportKeyword &&
          node.arguments.length === 1 &&
          is.isStringLiteral(node.arguments[0])
        ) {
          imports.push(node.arguments[0].text);
        }
        node.forEachChild(visit);
      };
      const retained = await api.createSourceFileFromFile(file);
      retained.sourceFile.forEachChild(visit);
      await retained.dispose();
      return { allowed, file, imports, owner };
    })
  );
  for (const { allowed, file, imports, owner } of records) {
    for (const spec of imports) {
      if (builtin(spec)) {
        continue;
      }
      // Relative imports must stay inside the owner's own tree.
      if (spec.startsWith(".")) {
        const resolved = path.resolve(path.dirname(file), spec);
        const ownerRoot = path.join(tree, owner);
        if (!resolved.startsWith(ownerRoot + path.sep)) {
          found.push({
            detail: `relative import escapes ${owner}: ${spec}`,
            file: path.relative(ROOT, file),
            owner,
            rule: "boundary",
          });
        }
        continue;
      }
      if (allowed.some((a) => spec === a || spec.startsWith(`${a}/`))) {
        continue;
      }
      // A package may import itself (its own exports and tests).
      if (
        spec === `@homelab/${owner.split("/")[1]}` ||
        spec.startsWith(`@homelab/${owner.split("/")[1]}/`)
      ) {
        continue;
      }
      // A @homelab/* spec outside the allowed list is the violation;
      // anything else at all (npm deps) is out of scope here: knip and
      // the lockfile govern third-party dependencies.
      if (spec.startsWith("@homelab/")) {
        found.push({
          detail: `${owner} imports ${spec}, which its module does not allow`,
          file: path.relative(ROOT, file),
          owner,
          rule: "boundary",
        });
      }
    }
  }
  return found;
};

const problems = [];

// The self-test first: every fixture violation must be caught.
const fixtureDir = path.join(ROOT, "scripts/boundaries-fixtures");
if (existsSync(fixtureDir)) {
  const expected = walk(fixtureDir).flatMap((file) => {
    const text = readFileSync(file, "utf-8");
    return [...text.matchAll(/^\/\/\s*violation:\s*(?<why>.+)$/gmu)].map(
      (m) => ({ file: path.relative(ROOT, file), why: m.groups.why })
    );
  });
  const caught = await scan(fixtureDir);
  for (const want of expected) {
    const hit = caught.some((v) => v.file === want.file);
    if (!hit) {
      problems.push(`fixture not caught: ${want.file} (${want.why})`);
    }
  }
  for (const v of caught) {
    if (!expected.some((want) => want.file === v.file)) {
      problems.push(`unexpected fixture violation: ${v.file}: ${v.detail}`);
    }
  }
} else {
  problems.push("fixture set missing: scripts/boundaries-fixtures");
}

const violations = await scan(ROOT);
problems.push(...violations.map((v) => `${v.file}: boundary: ${v.detail}`));

if (problems.length > 0) {
  console.error(`boundaries: ${problems.length} problem(s)`);
  for (const p of problems) {
    console.error(`  ${p}`);
  }
  process.exit(1);
}
console.log("boundaries: clean (fixtures verified)");
