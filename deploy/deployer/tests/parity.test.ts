import assert from "node:assert/strict";
import type { ExecFileException } from "node:child_process";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const deployCases = [
  ["deploy", 0, "fixture: patched deployment/app"],
  ["no-changes", 0, "3333333: no changes"],
  ["patch-retry", 0, "fixture: patched deployment/app"],
  ["api-denied", 1, "cannot read CI runs"],
  ["e2e-denied", 1, "cannot read E2E runs"],
  ["e2e-invalid", 1, "cannot parse E2E runs"],
  ["e2e-missing", 1, "has green ci and e2e"],
  ["e2e-newest-failed", 1, "has green ci and e2e"],
  ["e2e-head-green", 0, "deploying 5555555"],
  ["e2e-head-cancelled", 0, "deploying 3333333"],
  ["e2e-head-missing", 0, "deploying 3333333"],
  ["e2e-full-page", 0, "deploying 3333333"],
  ["e2e-truncated", 1, "cannot parse E2E runs"],
  ["no-green", 1, "no commit in the last 100"],
  ["registry-denied", 1, "cannot list the tags"],
  ["no-image", 1, "no green build"],
  ["empty-tags", 1, "no green build"],
  ["no-digest", 1, "cannot resolve"],
  ["render-failed", 5, "fixture: render refused"],
  ["diff-denied", 1, "server-side dry run failed"],
  ["apply-denied", 13, "fixture: apply forbidden"],
  ["rollout-failed", 1, "fixture: rollout failed"],
  ["stale-generation", 1, "fixture: rolled out"],
  ["stale-uid", 1, "fixture: rolled out"],
  ["stale-revision", 1, "fixture: rolled out"],
  ["patch-denied", 1, "Error from server (Forbidden): fixture"],
  ["patch-exhausted", 1, "Error from server (Conflict): fixture"],
] as const;

const rollbackCases = [
  ["rollback", 0, "applied"],
  ["stateful-retry", 0, "applied"],
  ["stateful-conflict-exhausted", 1, "the next run will retry"],
  ["already-applied", 0, "applied"],
  ["no-request", 0, ""],
  ["already-finished", 0, ""],
  ["rollback-ineligible", 1, "The workload is not eligible"],
  ["pause-denied", 1, "Could not verify the deployer is paused"],
  ["unpaused", 1, "The deployer must be paused and idle"],
  ["rollback-replaced", 1, "The workload was replaced"],
  ["stale-anchor", 1, "The workload or its previous good revision changed"],
  ["rollback-denied", 1, "Kubernetes rejected the rollback dry run"],
  [
    "rollback-extra-settings",
    1,
    "Kubernetes would keep pod settings outside the recorded revision",
  ],
] as const;

const src = path.join(import.meta.dirname, "../src");
const fixtures = path.join(import.meta.dirname, "fake-command.ts");
const execFileAsync = promisify(execFile);

const setup = () => {
  const tmp = mkdtempSync(path.join(tmpdir(), "deployer-parity-"));
  const work = path.join(tmp, "work");
  const fixtureDeploy = path.join(tmp, "deploy.mjs");
  writeFileSync(
    fixtureDeploy,
    `
    import { deployProgram } from ${JSON.stringify(pathToFileURL(path.join(src, "deploy.ts")).href)};
    import { runMain } from ${JSON.stringify(pathToFileURL(path.join(src, "shared.ts")).href)};
    runMain(import.meta.url, deployProgram(process.env.FIXTURE_WORK));
  `
  );
  for (const tool of ["git", "gh", "curl", "kubectl"]) {
    writeFileSync(
      path.join(tmp, tool),
      '#!/bin/sh\nexec "$FIXTURE_NODE" "$FIXTURE_FAKE" "${0##*/}" "$@"\n',
      { mode: 0o755 }
    );
  }
  const run = (scenario: string, entry: string) => {
    const traceFile = path.join(tmp, "trace");
    writeFileSync(traceFile, "");
    return execFileAsync(process.execPath, [entry, "--unused"], {
      encoding: "utf-8",
      env: {
        ...process.env,
        PATH: `${tmp}:${process.env.PATH}`,
        FIXTURE_CASE: scenario,
        FIXTURE_TRACE: traceFile,
        FIXTURE_NODE: process.execPath,
        FIXTURE_FAKE: fixtures,
        FIXTURE_WORK: work,
        KUBECONFIG: "/dev/null",
        TMPDIR: tmp,
      },
      timeout: 30_000,
    })
      .then(
        ({ stdout, stderr }) => ({ status: 0, stdout, stderr }),
        (error: ExecFileException & { stdout: string; stderr: string }) => {
          assert.equal(error.signal ?? null, null);
          if (typeof error.code !== "number") {
            throw error;
          }
          return {
            status: error.code,
            stdout: error.stdout,
            stderr: error.stderr,
          };
        }
      )
      .then((result) => ({
        ...result,
        trace: readFileSync(traceFile, "utf-8").replaceAll(tmp, "<tmp>"),
      }));
  };

  return { tmp, fixtureDeploy, run };
};

const registerScenarios = () => {
  for (const [kind, cases] of [
    ["deploy", deployCases],
    ["rollback", rollbackCases],
  ] as const) {
    for (const [scenario, status, expected] of cases) {
      test(`Effect deployer: ${scenario}`, (t) => {
        const { tmp, fixtureDeploy, run } = setup();
        t.after(() => rmSync(tmp, { recursive: true, force: true }));
        const tsPath =
          kind === "deploy" ? fixtureDeploy : path.join(src, "rollback.ts");
        // Captured from the shell entrypoints before cutover, with temp paths and trace timestamps normalized.
        const golden = JSON.parse(
          readFileSync(
            path.join(import.meta.dirname, "golden", `${scenario}.json`),
            "utf-8"
          )
        );
        return run(scenario, tsPath).then((ts) => {
          assert.deepEqual(ts, golden);
          assert.equal(ts.status, status, ts.stderr);
          assert.ok((ts.stdout + ts.stderr + ts.trace).includes(expected));
          if (scenario === "deploy") {
            assert.match(
              ts.stdout,
              /main @ 5555555: newest ci run in_progress/u
            );
            assert.match(
              ts.stdout,
              /main @ 5555555: newest e2e run in_progress/u
            );
            assert.match(ts.stdout, /deploying 3333333/u);
            assert.match(ts.stdout, /factory\/worker:sha-1111111 -> sha256:/u);
            assert.match(ts.stdout, /\/worker:sha-3333333 -> sha256:/u);
            assert.doesNotMatch(ts.trace, /skip:latest|"gh"/u);
            assert.match(
              ts.trace,
              /"diff"[^\n]+\n[^\n]+"apply"[^\n]+\n[^\n]+"get","deployment\/app"/u
            );
          }
          if (
            [
              "api-denied",
              "e2e-denied",
              "e2e-invalid",
              "e2e-missing",
              "e2e-newest-failed",
              "no-green",
              "registry-denied",
              "no-image",
              "no-digest",
              "render-failed",
              "diff-denied",
              "stale-anchor",
              "pause-denied",
            ].includes(scenario)
          ) {
            assert.doesNotMatch(ts.trace, /"apply"/u);
          }
          if (
            ["rollback-denied", "rollback-extra-settings"].includes(scenario)
          ) {
            assert.equal(ts.trace.match(/"apply"/gu)?.length, 1);
            assert.match(ts.trace, /--dry-run=server/u);
          }
          if (scenario === "stateful-conflict-exhausted") {
            assert.equal(ts.trace.match(/"delete"/gu)?.length, 3);
            assert.doesNotMatch(ts.trace, /"patch"/u);
          }
        });
      });
    }
  }
};

describe(
  "Deployer parity",
  { concurrency: Math.min(4, availableParallelism()) },
  registerScenarios
);
