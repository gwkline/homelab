import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { manifests as postgres } from "../../deploy/postgres/manifests.ts";
import type { ManifestBundle } from "./manifest-schema.ts";
import { renderBase, renderManifests } from "./render-manifests.ts";

it.live("committed YAML matches the typed leaf manifests", () =>
  Effect.gen(function* verifyCommittedYaml() {
    const problems = yield* renderManifests(
      path.join(import.meta.dirname, "../.."),
      "check"
    );
    expect(problems).toStrictEqual([]);
  }).pipe(Effect.provide(NodeServices.layer))
);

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

it.live(
  "render detects modified, missing, extra, invalid and empty YAML",
  (t) => {
    const root = mkdtempSync(path.join(tmpdir(), "leaf-manifests-test-"));
    t.onTestFinished(() => rmSync(root, { force: true, recursive: true }));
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

    return Effect.gen(function* verifyDrift() {
      const check = renderBase(root, "fixture", fixtures, "check");
      const problems = yield* check;
      expect(problems.length).toBe(5);
      expect(problems).toContain(`${base}/modified.yaml: manifest drift`);
      expect(problems).toContain(`${base}/missing.yaml: missing YAML file`);
      expect(problems).toContain(`${base}/extra.yaml: unexpected YAML file`);
      expect(problems).toContain(`${base}/empty.yaml: manifest drift`);
      expect(
        problems.some((problem) =>
          problem.startsWith(`${base}/invalid.yaml: invalid YAML:`)
        )
      ).toBeTruthy();

      expect(
        yield* renderBase(root, "fixture", fixtures, "write")
      ).toStrictEqual([`${base}/extra.yaml: unexpected YAML file`]);
      expect(yield* check).toStrictEqual([
        `${base}/extra.yaml: unexpected YAML file`,
      ]);
      expect(readFileSync(path.join(dir, "unchanged.yaml"), "utf-8")).toBe(
        same
      );
    }).pipe(Effect.provide(NodeServices.layer));
  }
);

it.live("an invalid builder is diagnosed without writing its YAML", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "leaf-manifests-test-"));
  t.onTestFinished(() => rmSync(root, { force: true, recursive: true }));
  const metadata = { name: "no-namespace", namespce: "agents" };
  const invalid = {
    "invalid.yaml": [{ apiVersion: "v1", kind: "Namespace", metadata }],
  } satisfies ManifestBundle;

  return Effect.gen(function* verifySchemaFailure() {
    const problems = yield* renderBase(root, "fixture", invalid, "write");
    expect(problems.length).toBe(1);
    expect(problems[0] ?? "").toMatch(
      /^deploy\/fixture\/base\/invalid\.yaml: invalid builder manifest:/u
    );
    expect(problems[0] ?? "").toMatch(/namespce/u);
    const empty = yield* renderBase(root, "fixture", {}, "check");
    expect(empty).toStrictEqual([]);
  }).pipe(Effect.provide(NodeServices.layer));
});

it.live(
  "Postgres rendering manages the Cluster and backup files without rewriting passthrough YAML",
  (t) => {
    const root = mkdtempSync(path.join(tmpdir(), "postgres-manifests-test-"));
    t.onTestFinished(() => rmSync(root, { force: true, recursive: true }));
    const base = "deploy/postgres/base";
    const dir = path.join(root, base);
    mkdirSync(dir, { recursive: true });
    const passthrough = "# Maintained separately\n";
    const netpol = path.join(dir, "netpol.yaml");
    writeFileSync(netpol, passthrough);

    return Effect.gen(function* verifyPostgresDrift() {
      const render = (mode: "check" | "write") =>
        renderBase(root, "postgres", postgres, mode, ["netpol.yaml"]);
      expect(yield* render("check")).toStrictEqual([
        `${base}/backup.yaml: missing YAML file`,
        `${base}/cluster.yaml: missing YAML file`,
      ]);
      expect(yield* render("write")).toStrictEqual([]);
      expect(readFileSync(netpol, "utf-8")).toBe(passthrough);
      expect(yield* render("check")).toStrictEqual([]);
      writeFileSync(
        path.join(dir, "backup.yaml"),
        readFileSync(path.join(dir, "backup.yaml"), "utf-8").replace(
          "name: pg-backup\n",
          "name: other-claim\n"
        )
      );
      expect(yield* render("check")).toStrictEqual([
        `${base}/backup.yaml: manifest drift`,
      ]);
    }).pipe(Effect.provide(NodeServices.layer));
  }
);
