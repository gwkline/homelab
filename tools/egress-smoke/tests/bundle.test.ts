import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
import { assert } from "vitest";

import { bundleProbe } from "../src/bundle.ts";

it.effect(
  "runs the standalone Node artifact without dependencies or access to the network",
  () =>
    Effect.gen(function* testBundle() {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped();
      const artifact = path.join(directory, "egress-smoke.mjs");
      yield* fs.writeFileString(artifact, yield* bundleProbe);
      const result = yield* Effect.sync(() =>
        spawnSync(process.execPath, [artifact], {
          cwd: directory,
          encoding: "utf-8",
          env: { EGRESS_SMOKE_LAN_PORT: "invalid" },
        })
      );
      assert.equal(result.status, 1);
      assert.include(result.stderr, "[egress-smoke]");
      assert.include(result.stderr, "EGRESS_SMOKE_LAN_PORT");
      assert.equal(result.stdout, "");
    }).pipe(Effect.provide(NodeServices.layer))
);

it.effect(
  "starts the operator launcher with a fake kubectl and forwards the caller's kubeconfig",
  () =>
    Effect.gen(function* testLauncher() {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped();
      const kubectl = path.join(directory, "kubectl");
      const kubeconfig = path.join(directory, "fixture-context");
      yield* fs.writeFileString(
        kubectl,
        `#!${process.execPath}
if (process.env.KUBECONFIG !== process.argv[1].replace(/kubectl$/, "fixture-context") ||
    process.argv[2] !== "get" || process.argv[3] !== "nodes") process.exit(99);
console.error("fixture: selected kubeconfig reached kubectl");
process.exitCode = 7;
`
      );
      yield* fs.chmod(kubectl, 0o755);
      const launcher = fileURLToPath(
        new URL("../src/launch.ts", import.meta.url)
      );
      const result = yield* Effect.sync(() =>
        spawnSync(process.execPath, [launcher], {
          cwd: directory,
          encoding: "utf-8",
          env: { KUBECONFIG: kubeconfig, PATH: directory },
          timeout: 4000,
        })
      );
      assert.equal(
        result.stderr.trim(),
        "fixture: selected kubeconfig reached kubectl"
      );
      assert.equal(result.status, 7);
      assert.equal(result.stdout, "");
    }).pipe(Effect.provide(NodeServices.layer))
);
