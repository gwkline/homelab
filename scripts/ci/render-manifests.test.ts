import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { NodeServices } from "@effect/platform-node";
import { Effect } from "effect";

import { manifests as postgres } from "../../deploy/postgres/manifests.ts";
import type { ManifestBundle } from "./manifest-schema.ts";
import { renderBase, renderManifests } from "./render-manifests.ts";

test("committed YAML matches the typed leaf manifests", () =>
  Effect.runPromise(
    Effect.gen(function* verifyCommittedYaml() {
      const problems = yield* renderManifests(
        path.join(import.meta.dirname, "../.."),
        "check"
      );
      assert.deepEqual(problems, []);
    }).pipe(Effect.provide(NodeServices.layer))
  ));

const fixtures = {
  "empty.yaml": [
    { apiVersion: "v1", kind: "Namespace", metadata: { name: "nonempty" } },
  ],
  "invalid.yaml": [
    { apiVersion: "v1", kind: "Namespace", metadata: { name: "valid" } },
  ],
  "missing.yaml": [
    { apiVersion: "v1", kind: "Namespace", metadata: { name: "one" } },
    { apiVersion: "v1", kind: "Namespace", metadata: { name: "two" } },
  ],
  "modified.yaml": [
    { apiVersion: "v1", kind: "Namespace", metadata: { name: "expected" } },
  ],
  "unchanged.yaml": [
    { apiVersion: "v1", kind: "Namespace", metadata: { name: "same" } },
  ],
} satisfies ManifestBundle;

test("render detects modified, missing, extra, invalid and empty YAML", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "leaf-manifests-test-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const base = "deploy/fixture/base";
  const dir = path.join(root, base);
  mkdirSync(dir, { recursive: true });
  const same =
    "# preserve this comment\nmetadata: { name: same }\nkind: Namespace\napiVersion: v1\n";
  writeFileSync(path.join(dir, "unchanged.yaml"), same);
  writeFileSync(
    path.join(dir, "modified.yaml"),
    "apiVersion: v1\nkind: Namespace\nmetadata: {name: different}\n"
  );
  writeFileSync(path.join(dir, "extra.yaml"), "kind: Namespace\n");
  writeFileSync(path.join(dir, "invalid.yaml"), "metadata: [\n");
  writeFileSync(path.join(dir, "empty.yaml"), "# no documents\n");
  writeFileSync(path.join(dir, "extra.txt"), "not YAML\n");

  return Effect.runPromise(
    Effect.gen(function* verifyDrift() {
      const check = renderBase(root, "fixture", fixtures, "check");
      const problems = yield* check;
      assert.equal(problems.length, 5);
      assert.ok(problems.includes(`${base}/modified.yaml: manifest drift`));
      assert.ok(problems.includes(`${base}/missing.yaml: missing YAML file`));
      assert.ok(problems.includes(`${base}/extra.yaml: unexpected YAML file`));
      assert.ok(problems.includes(`${base}/empty.yaml: manifest drift`));
      assert.ok(
        problems.some((problem) =>
          problem.startsWith(`${base}/invalid.yaml: invalid YAML:`)
        )
      );

      assert.deepEqual(yield* renderBase(root, "fixture", fixtures, "write"), [
        `${base}/extra.yaml: unexpected YAML file`,
      ]);
      assert.deepEqual(yield* check, [
        `${base}/extra.yaml: unexpected YAML file`,
      ]);
      assert.equal(
        readFileSync(path.join(dir, "unchanged.yaml"), "utf-8"),
        same
      );
    }).pipe(Effect.provide(NodeServices.layer))
  );
});

test("an invalid builder is diagnosed without writing its YAML", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "leaf-manifests-test-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const metadata = { name: "no-namespace", namespce: "agents" };
  const invalid = {
    "invalid.yaml": [{ apiVersion: "v1", kind: "Namespace", metadata }],
  } satisfies ManifestBundle;

  return Effect.runPromise(
    Effect.gen(function* verifySchemaFailure() {
      const problems = yield* renderBase(root, "fixture", invalid, "write");
      assert.equal(problems.length, 1);
      assert.match(
        problems[0] ?? "",
        /^deploy\/fixture\/base\/invalid\.yaml: invalid builder manifest:/u
      );
      assert.match(problems[0] ?? "", /namespce/u);
      const empty = yield* renderBase(root, "fixture", {}, "check");
      assert.deepEqual(empty, []);
    }).pipe(Effect.provide(NodeServices.layer))
  );
});

test("Postgres rendering manages the Cluster and backup files without rewriting passthrough YAML", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "postgres-manifests-test-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const base = "deploy/postgres/base";
  const dir = path.join(root, base);
  mkdirSync(dir, { recursive: true });
  const passthrough = "# Maintained separately\n";
  const netpol = path.join(dir, "netpol.yaml");
  writeFileSync(netpol, passthrough);

  return Effect.runPromise(
    Effect.gen(function* verifyPostgresDrift() {
      const render = (mode: "check" | "write") =>
        renderBase(root, "postgres", postgres, mode, ["netpol.yaml"]);
      assert.deepEqual(yield* render("check"), [
        `${base}/backup.yaml: missing YAML file`,
        `${base}/cluster.yaml: missing YAML file`,
      ]);
      assert.deepEqual(yield* render("write"), []);
      assert.equal(readFileSync(netpol, "utf-8"), passthrough);
      assert.deepEqual(yield* render("check"), []);
      writeFileSync(
        path.join(dir, "backup.yaml"),
        readFileSync(path.join(dir, "backup.yaml"), "utf-8").replace(
          "name: pg-backup\n",
          "name: other-claim\n"
        )
      );
      assert.deepEqual(yield* render("check"), [
        `${base}/backup.yaml: manifest drift`,
      ]);
    }).pipe(Effect.provide(NodeServices.layer))
  );
});
