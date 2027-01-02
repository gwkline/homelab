import assert from "node:assert/strict";
import type { ExecException } from "node:child_process";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { NodeFileSystem, NodeServices } from "@effect/platform-node";
import { ProcessLive } from "@homelab/process/live";
import { Effect, Layer, Sink, Stream } from "effect";
import { ChildProcess } from "effect/process";
import {
  ChildProcessSpawner,
  ExitCode,
  make,
  makeHandle,
  ProcessId,
} from "effect/process/ChildProcessSpawner";
import { TestClock } from "effect/testing";

import { deployProgram, DeployerReconciler } from "../src/deploy.ts";
import { hermesHoldAnnotation } from "../src/hermes-hold.ts";
import { rollbackProgram } from "../src/rollback.ts";
import { DeployerOutput, deployerExitCode } from "../src/shared.ts";
import type { HermesLiveMutation } from "./fake-command.ts";
import { fakeCommand } from "./fake-command.ts";
import { fixtureHttp, withFixtureReconciler } from "./parity-effects.ts";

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
  ["e2e-head-cancelled", 1, "does not advance live revision 5555555"],
  ["e2e-head-missing", 0, "deploying 3333333"],
  ["e2e-full-page", 0, "deploying 3333333"],
  ["e2e-truncated", 1, "cannot parse E2E runs"],
  ["release-success", 0, "deploying 5555555"],
  ["release-not-needed", 0, "deploying 5555555"],
  ["release-map-revert", 0, "worker@sha256:2222222"],
  ["release-map-missing", 1, "cannot read the release digest map"],
  ["release-inherited-rerun-failed", 0, "worker:sha-3333333"],
  ["release-pending", 1, "has no successful release"],
  ["release-cancelled", 1, "has no successful release"],
  ["release-failed", 1, "has no successful release"],
  ["release-rerun-failed", 0, "deploying 5555555"],
  ["release-rerun-pending", 0, "deploying 5555555"],
  ["release-rerun-cancelled", 0, "deploying 5555555"],
  ["release-rerun-success", 0, "deploying 5555555"],
  ["release-rerun-tied", 0, "newest release run failure"],
  ["release-rerun-tied-reversed", 0, "newest release run failure"],
  ["release-missing", 1, "has no successful release"],
  ["release-denied", 1, "cannot read RELEASE runs"],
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
const fakeCommandEntry = path.join(import.meta.dirname, "fake-command.ts");
const fixtureEffects = path.join(import.meta.dirname, "parity-effects.ts");
const execFileAsync = promisify(execFile);

const setupCli = (tmp: string, kind: "deploy" | "rollback") => {
  const work = path.join(tmp, "work");
  const fixtureDeploy = path.join(tmp, "deploy.mjs");
  writeFileSync(
    fixtureDeploy,
    `
    import { deployProgram, DeployerReconciler } from ${JSON.stringify(pathToFileURL(path.join(src, "deploy.ts")).href)};
    import { runMain } from ${JSON.stringify(pathToFileURL(path.join(src, "shared.ts")).href)};
    import { withFixtureHttp, withFixtureReconciler } from ${JSON.stringify(pathToFileURL(fixtureEffects).href)};
    runMain(import.meta.url, deployProgram(process.env.FIXTURE_WORK).pipe(
      withFixtureHttp(process.env.FIXTURE_CASE, process.env.FIXTURE_TRACE),
      withFixtureReconciler(DeployerReconciler, process.env.FIXTURE_CASE, process.env.FIXTURE_TRACE)
    ));
  `
  );
  const commands =
    kind === "deploy"
      ? ["git", "gh", "curl", "jq", "kubectl"]
      : ["git", "gh", "kubectl"];
  for (const tool of commands) {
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
        FIXTURE_FAKE: fakeCommandEntry,
        FIXTURE_WORK: work,
        KUBECONFIG: "/dev/null",
        TMPDIR: tmp,
      },
      timeout: 30_000,
    })
      .then(({ stdout, stderr }) => ({ status: 0, stdout, stderr }))
      .catch((error: ExecException & { stdout: string; stderr: string }) => {
        assert.equal(error.signal ?? null, null);
        if (typeof error.code !== "number") {
          throw error;
        }
        return {
          status: error.code,
          stdout: error.stdout,
          stderr: error.stderr,
        };
      })
      .then((result) => ({
        ...result,
        trace: readFileSync(traceFile, "utf-8").replaceAll(tmp, "<tmp>"),
      }));
  };

  return { fixtureDeploy, run };
};

const outputStream = (text: string) =>
  text === "" ? Stream.empty : Stream.encodeText(Stream.make(text));

const fixtureSpawner = (
  scenario: string,
  trace: string,
  kind: "deploy" | "rollback",
  previousPass?: string,
  mutateHermesLive?: HermesLiveMutation
) =>
  Layer.effect(
    ChildProcessSpawner,
    ChildProcessSpawner.pipe(
      Effect.map((live) =>
        make(
          Effect.fnUntraced(function* spawnFixture(command) {
            assert.ok(ChildProcess.isStandardCommand(command));
            if (kind === "deploy") {
              assert.notEqual(command.command, "curl");
              assert.notEqual(command.command, "jq");
            }
            if (command.command === "jq") {
              return yield* live.spawn(command);
            }
            const args = command.args.map((arg) => {
              assert.ok(typeof arg === "string");
              return arg;
            });
            const input = command.options.stdin;
            const stdin = Stream.isStream(input)
              ? yield* Stream.mkString(Stream.decodeText(input))
              : "";
            const result = yield* Effect.promise(() =>
              Promise.resolve(
                fakeCommand(
                  command.command,
                  args,
                  scenario,
                  trace,
                  () => stdin,
                  previousPass,
                  mutateHermesLive
                )
              )
            );
            if (
              scenario === "desktop-window-closes" &&
              command.command === "kubectl" &&
              args[0] === "diff" &&
              result.exitCode === 1 &&
              readFileSync(args.at(-1) ?? "", "utf-8").includes(
                '"name": "t3code-desktop"'
              )
            ) {
              yield* TestClock.setTime(Date.parse("2026-07-01T10:00:00Z"));
            }
            const code = ExitCode(result.exitCode);
            return makeHandle({
              all: outputStream(result.stdout + result.stderr),
              exitCode: Effect.succeed(code),
              exitStatus: Effect.succeed({ _tag: "Exited", code }),
              getInputFd: () => Sink.drain,
              getOutputFd: () => Stream.empty,
              isRunning: Effect.succeed(false),
              kill: () => Effect.void,
              pid: ProcessId(0),
              stderr: outputStream(result.stderr),
              stdin: Sink.drain,
              stdout: outputStream(result.stdout),
              unref: Effect.succeed(Effect.void),
            });
          })
        )
      )
    )
  ).pipe(Layer.provide(NodeServices.layer));

const runInProcess = (
  tmp: string,
  scenario: string,
  kind: "deploy" | "rollback",
  signal: AbortSignal,
  now?: number,
  previousPass?: string,
  mutateHermesLive?: HermesLiveMutation
) => {
  const trace = path.join(tmp, "trace");
  writeFileSync(trace, "");
  const runtime = ProcessLive.pipe(
    Layer.provideMerge(
      fixtureSpawner(scenario, trace, kind, previousPass, mutateHermesLive)
    ),
    Layer.merge(NodeFileSystem.layer),
    Layer.merge(fixtureHttp(scenario, trace))
  );
  const program =
    kind === "deploy" ? deployProgram(path.join(tmp, "work")) : rollbackProgram;
  let stdout = "";
  let stderr = "";
  const run = deployerExitCode(program).pipe(
    Effect.provide(runtime),
    withFixtureReconciler(DeployerReconciler, scenario, trace),
    Effect.provideService(DeployerOutput, {
      stderr: (text) => {
        stderr += text;
      },
      stdout: (text) => {
        stdout += text;
      },
    }),
    Effect.map((status) => ({
      status,
      stderr,
      stdout,
      trace: readFileSync(trace, "utf-8").replaceAll(tmp, "<tmp>"),
    }))
  );
  return Effect.runPromise(
    now === undefined
      ? run
      : TestClock.setTime(now).pipe(
          Effect.andThen(run),
          Effect.provide(TestClock.layer())
        ),
    { signal }
  );
};

const runScenario = (
  tmp: string,
  scenario: string,
  kind: "deploy" | "rollback",
  signal: AbortSignal
) => {
  if (scenario === "deploy" || scenario === "rollback-denied") {
    const { fixtureDeploy, run } = setupCli(tmp, kind);
    return run(
      scenario,
      kind === "deploy" ? fixtureDeploy : path.join(src, "rollback.ts")
    );
  }
  return runInProcess(tmp, scenario, kind, signal);
};

const registerScenarios = () => {
  for (const [kind, cases] of [
    ["deploy", deployCases],
    ["rollback", rollbackCases],
  ] as const) {
    for (const [scenario, status, expected] of cases) {
      test(`Effect deployer: ${scenario}`, { timeout: 30_000 }, (t) => {
        const tmp = mkdtempSync(path.join(tmpdir(), "deployer-parity-"));
        t.after(() => rmSync(tmp, { recursive: true, force: true }));
        const goldenPath = path.join(
          import.meta.dirname,
          "golden",
          `${scenario}.json`
        );
        return runScenario(tmp, scenario, kind, t.signal).then((ts) => {
          assert.equal(ts.status, status, ts.stdout + ts.stderr);
          assert.ok((ts.stdout + ts.stderr + ts.trace).includes(expected));
          assert.deepEqual(ts, JSON.parse(readFileSync(goldenPath, "utf-8")));
          if (scenario === "e2e-head-cancelled") {
            assert.doesNotMatch(ts.trace, /"(?:checkout|apply|reconcile)"/u);
          }
          if (scenario === "release-map-revert") {
            assert.match(ts.trace, /"reconcile"/u);
            assert.doesNotMatch(ts.trace, /\/tags\/list|worker\/manifests\//u);
          }
          if (kind === "deploy") {
            assert.doesNotMatch(ts.trace, /"tool":"(?:curl|jq)"/u);
          }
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
            assert.match(ts.stdout, /\/worker:sha-3333333 -> sha256:/u);
            assert.doesNotMatch(ts.trace, /skip:latest|"gh"/u);
            assert.match(
              ts.trace,
              /"diff"[^\n]+"--field-manager=alchemy"[^\n]+\n[^\n]+"reconcile"[^\n]+\n[^\n]+"get","deployment\/app"/u
            );
          }
          if (
            [
              "api-denied",
              "e2e-denied",
              "e2e-invalid",
              "e2e-missing",
              "e2e-newest-failed",
              "release-pending",
              "release-map-missing",
              "release-cancelled",
              "release-failed",
              "release-missing",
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
            assert.doesNotMatch(ts.trace, /"(?:apply|reconcile)"/u);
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

test("a failed full refresh cannot replace the successful release record", (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), "deployer-release-attempt-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  return runInProcess(
    tmp,
    "release-map-failed-refresh",
    "deploy",
    t.signal
  ).then(({ status, stderr, stdout, trace }) => {
    assert.equal(status, 0, stderr);
    assert.match(stdout, /worker@sha256:2222222/u);
    assert.match(trace, /"reconcile","regular"/u);
    assert.doesNotMatch(trace, /worker@sha256:fffffff/u);
  });
});

test("deployer accepts a workflow run with a null status", (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), "deployer-null-status-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  return runInProcess(tmp, "ci-null-status", "deploy", t.signal).then(
    ({ status, stderr, stdout, trace }) => {
      assert.equal(status, 0, stderr);
      assert.match(stdout, /main @ 5555555: newest ci run none/u);
      assert.match(stdout, /deploying 3333333/u);
      assert.match(
        trace,
        /"diff","--server-side","--field-manager=alchemy"[^\n]+\n[^\n]+"reconcile","regular"/u
      );
    }
  );
});

for (const [scenario, expected] of [
  ["null-tags", "no green build"],
  ["missing-tags", "no green build"],
  ["invalid-tags", "cannot list the tags"],
  ["invalid-token", "cannot list the tags"],
  ["invalid-link", "cannot list the tags"],
  ["digest-denied", "cannot resolve"],
  ["invalid-digest", "Expected"],
] as const) {
  test(`deployer registry response: ${scenario}`, (t) => {
    const tmp = mkdtempSync(path.join(tmpdir(), "deployer-registry-"));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    return runInProcess(tmp, scenario, "deploy", t.signal).then(
      ({ status, stderr, trace }) => {
        assert.equal(status, 1, stderr);
        assert.ok(stderr.startsWith(expected), stderr);
        assert.doesNotMatch(trace, /"diff"|"reconcile"/u);
      }
    );
  });
}

for (const [scenario, skipped, reason] of [
  ["stalled-crashloop", false, ""],
  ["stalled-insufficient", false, ""],
  ["stalled-node-notready", true, "pods Pending on node(s) not ready"],
  [
    "stalled-volume-affinity",
    true,
    "pods Pending on volume node affinity conflict",
  ],
  [
    "stalled-stateful-terminating",
    true,
    "pod stuck Terminating on an unreachable node",
  ],
  ["stalled-stateful-evicting", false, ""],
  ["stalled-stateful-preempted", false, ""],
  [
    "stalled-stateful-pinned-absent",
    true,
    "pinned node gkline-desktop is not in the cluster",
  ],
  ["stalled-stateful-pinned-busy", false, ""],
] as const) {
  test(
    `deployer dead-node rollout skip: ${scenario}`,
    { timeout: 30_000 },
    (t) => {
      const tmp = mkdtempSync(path.join(tmpdir(), "deployer-stalled-"));
      t.after(() => rmSync(tmp, { recursive: true, force: true }));
      return runInProcess(tmp, scenario, "deploy", t.signal).then(
        ({ status, stderr, stdout, trace }) => {
          assert.match(trace, /"get","pods","-l","app=app","-o","json"/u);
          if (skipped) {
            assert.equal(status, 0, stderr);
            const workload = scenario.startsWith("stalled-stateful-")
              ? "statefulset"
              : "deployment";
            assert.ok(
              stdout.includes(
                `skip agents/${workload}/app: ${reason}; continuing without the rollout wait\n`
              ),
              stdout
            );
            assert.doesNotMatch(trace, /"rollout"/u);
            assert.doesNotMatch(
              trace,
              /"patch","(?:deployment|statefulset)\/app"/u
            );
          } else {
            assert.equal(status, 1, stderr);
            assert.match(
              trace,
              /"rollout","status","(?:deployment|statefulset)\/app"/u
            );
            assert.ok(stderr.includes("fixture: rollout failed"), stderr);
          }
        }
      );
    }
  );
}

for (const [scenario, time, status] of [
  ["pass-done", "2026-01-01T12:05:00Z", 0],
  ["pass-failed", "2026-01-01T12:01:00Z", 1],
] as const) {
  test(`deployer skips an unchanged HEAD: ${scenario}`, (t) => {
    const tmp = mkdtempSync(path.join(tmpdir(), "deployer-pass-"));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    return runInProcess(
      tmp,
      scenario,
      "deploy",
      t.signal,
      Date.parse(time)
    ).then((result) => {
      assert.equal(result.status, status, result.stderr);
      assert.match(result.stdout, /not due again yet/u);
      assert.doesNotMatch(result.trace, /"clone"|"http"|"patch"/u);
    });
  });
}

for (const [scenario, time, expected] of [
  ["desktop-window-closed", "2026-01-01T07:59:59Z", "not submitted"],
  ["desktop-window-open", "2026-01-01T08:00:00Z", "applied"],
  ["desktop-window-closed", "2026-01-01T11:00:00Z", "not submitted"],
  ["desktop-window-open", "2026-07-01T07:00:00Z", "applied"],
  ["desktop-window-open", "2026-07-01T09:59:59Z", "applied"],
  ["desktop-window-closes", "2026-07-01T09:59:59Z", "diff only"],
  ["desktop-window-closed", "2026-07-01T10:00:00Z", "not submitted"],
  ["desktop-diff-denied", "2026-07-01T07:00:00Z", "rejected"],
] as const) {
  test(`desktop maintenance window: ${scenario} at ${time}`, (t) => {
    const tmp = mkdtempSync(path.join(tmpdir(), "deployer-desktop-"));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    return runInProcess(
      tmp,
      scenario,
      "deploy",
      t.signal,
      Date.parse(time)
    ).then(({ status, stderr, stdout, trace }) => {
      assert.equal(status, expected === "rejected" ? 1 : 0, stderr);
      assert.match(trace, /"reconcile","regular"[^\n]+Deployment/u);
      assert.match(trace, /"rollout","status","deployment\/app"/u);
      const desktopDiff = /"diff"[^\n]+t3code-desktop/u;
      const desktopApply = /"reconcile","desktop"[^\n]+t3code-desktop/u;
      const desktopRollout =
        /"rollout","status","statefulset\/t3code-desktop"/u;
      if (expected === "applied") {
        assert.match(trace, desktopDiff);
        assert.match(trace, desktopApply);
        assert.match(trace, desktopRollout);
        assert.doesNotMatch(stdout, /deferring/u);
      } else {
        assert.doesNotMatch(trace, desktopApply);
        assert.doesNotMatch(trace, desktopRollout);
        if (expected === "not submitted") {
          assert.doesNotMatch(trace, desktopDiff);
        } else {
          assert.match(trace, desktopDiff);
        }
        if (expected === "rejected") {
          assert.match(stderr, /desktop admission refused/u);
        } else {
          assert.match(
            stdout,
            /deferring agents\/statefulset\/t3code-desktop/u
          );
        }
      }
    });
  });
}

const workFixtureTime = Date.parse("2026-01-01T09:00:00Z");

for (const [scenario, message] of [
  ["off", undefined],
  ["queue-missing", undefined],
  ["queue-missing-running", undefined],
  ["queue-missing-zero", undefined],
  ["queue-missing-zero-held", /fixture-hold.*fixture cutover/u],
  ["queue-recreated-zero-held", /fixture-hold.*fixture cutover/u],
  ["released-running", undefined],
  ["held", /fixture-hold.*fixture cutover/u],
  ["malformed", /invalid deployer\.homelab\/hermes-legacy-hold annotation/u],
] as const) {
  test(`legacy Hermes deploy hold: ${scenario}`, (t) => {
    const tmp = mkdtempSync(path.join(tmpdir(), "deployer-hermes-"));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    return runInProcess(
      tmp,
      `hermes-deploy-${scenario}`,
      "deploy",
      t.signal
    ).then(({ status, stderr, stdout, trace }) => {
      assert.equal(status, 0, stderr);
      assert.match(trace, /"kustomize","deploy\/hermes\/base"/u);
      assert.match(trace, /"reconcile","regular"[^\n]+Deployment/u);
      const diff = /"diff"[^\n]+hermes/u;
      const reconcile = /"reconcile","regular"[^\n]+hermes/u;
      const sync = /"rollout","status","statefulset\/hermes"/u;
      const pass = /"patch","configmap"[^\n]+legacyHermes[^\n]+held/u;
      if (message) {
        assert.match(stdout, /holding agents\/statefulset\/hermes:/u);
        assert.match(stdout, message);
        assert.doesNotMatch(trace, diff);
        assert.doesNotMatch(trace, reconcile);
        assert.doesNotMatch(trace, sync);
        assert.match(trace, pass);
      } else {
        assert.doesNotMatch(stdout, /holding/u);
        assert.match(trace, diff);
        assert.match(trace, /"diff"[^\n]+hermes[^\n]+replicas[^\n]+: 1/u);
        assert.match(trace, reconcile);
        assert.match(trace, sync);
        assert.doesNotMatch(trace, pass);
      }
    });
  });
}

for (const scenario of ["denied", "timeout", "invalid-json"]) {
  test(`deployer reads the Hermes hold independently of the queue: ${scenario}`, (t) => {
    const tmp = mkdtempSync(path.join(tmpdir(), "deployer-hermes-queue-"));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    return runInProcess(
      tmp,
      `hermes-deploy-queue-${scenario}-held`,
      "deploy",
      t.signal
    ).then(({ status, stderr, stdout, trace }) => {
      assert.equal(status, 0, stderr);
      assert.match(stdout, /holding agents\/statefulset\/hermes:/u);
      assert.match(trace, /"reconcile","regular"[^\n]+Deployment/u);
      assert.doesNotMatch(trace, /"reconcile","regular"[^\n]+hermes/u);
    });
  });
}

for (const [scenario, message] of [
  ["read-error", /fixture: StatefulSet read failed/u],
  ["invalid-live", /cannot verify legacy Hermes hold; applying nothing/u],
  ["incomplete-live", /cannot verify legacy Hermes hold; applying nothing/u],
] as const) {
  test(`deployer does not apply when the legacy Hermes hold is unreadable: ${scenario}`, (t) => {
    const tmp = mkdtempSync(path.join(tmpdir(), "deployer-hermes-live-"));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    return runInProcess(
      tmp,
      `hermes-deploy-${scenario}`,
      "deploy",
      t.signal
    ).then(({ status, stderr, trace }) => {
      assert.doesNotMatch(trace, /"diff"|"reconcile"|"rollout"/u);
      assert.equal(
        status,
        1,
        `expected a failed pass, got ${status}: ${stderr}`
      );
      assert.match(stderr, message);
    });
  });
}

test("a due pass clears the previous Hermes hold record after release", (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), "deployer-hermes-release-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const lastPass = (trace: string) => {
    const line = trace
      .trimEnd()
      .split("\n")
      .findLast((entry) => entry.includes('"patch","configmap"'));
    assert.ok(line, "expected a pass state patch");
    const { argv } = JSON.parse(line);
    const patch = JSON.parse(argv[argv.indexOf("-p") + 1]);
    return patch.metadata.annotations["deployer.homelab/pass"] as string;
  };
  return runInProcess(
    tmp,
    "hermes-deploy-held",
    "deploy",
    t.signal,
    Date.parse("2026-01-01T12:00:00Z")
  )
    .then((held) => {
      assert.equal(held.status, 0, held.stderr);
      const previousPass = lastPass(held.trace);
      assert.equal(JSON.parse(previousPass).legacyHermes, "held");
      return runInProcess(
        tmp,
        "hermes-deploy-released-running",
        "deploy",
        t.signal,
        Date.parse("2026-01-01T12:11:00Z"),
        previousPass
      );
    })
    .then((released) => {
      assert.equal(released.status, 0, released.stderr);
      assert.match(released.trace, /"reconcile","regular"[^\n]+hermes/u);
      const recorded = JSON.parse(lastPass(released.trace));
      assert.equal(recorded.legacyHermes, undefined);
    });
});

test("a hold added during diff does not stop an already-running pass", (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), "deployer-hermes-late-hold-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  return runInProcess(
    tmp,
    "hermes-deploy-hold-during-diff-running",
    "deploy",
    t.signal
  ).then(({ status, stderr, trace }) => {
    assert.equal(status, 0, stderr);
    const check = trace.indexOf(
      '"get","--ignore-not-found","statefulset/hermes"'
    );
    const diff = trace.indexOf('"diff"');
    assert.ok(check !== -1 && check < diff);
    assert.match(trace, /"diff"[^\n]+hermes/u);
    assert.match(trace, /"reconcile","regular"[^\n]+hermes/u);
  });
});

for (const [scenario, failure] of [
  [
    "hermes-rollback-zero-held",
    /"patch","configmap"[^\n]+failed[^\n]+Legacy Hermes is held/u,
  ],
  ["hermes-rollback-zero", undefined],
  [
    "hermes-rollback-invalid-live",
    /"patch","configmap"[^\n]+failed[^\n]+Could not verify the legacy Hermes hold/u,
  ],
  ["other-rollback-held", undefined],
] as const) {
  test(`legacy Hermes rollback hold: ${scenario}`, (t) => {
    const tmp = mkdtempSync(path.join(tmpdir(), "rollback-hermes-"));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    return runInProcess(tmp, scenario, "rollback", t.signal).then(
      ({ status, stderr, trace }) => {
        assert.equal(status, failure ? 1 : 0, stderr);
        if (failure) {
          assert.doesNotMatch(trace, /"apply"|"rollout"|"delete"/u);
          assert.match(trace, failure);
        } else {
          assert.match(trace, /"apply"/u);
          assert.match(trace, /"patch","configmap"[^\n]+applied/u);
        }
      }
    );
  });
}

// The queue asks for one workload and Kubernetes answers with held Hermes,
// whose UID, history and intent all match the request.
for (const [field, applies] of [
  ["name", 0],
  ["namespace", 0],
  ["kind", 0],
  ["dry-run", 1],
] as const) {
  for (const hold of field === "dry-run" ? [""] : ["", "-held"]) {
    test(`rollback stops when the returned workload is not the requested one: ${field}${hold}`, (t) => {
      const tmp = mkdtempSync(path.join(tmpdir(), "rollback-swapped-"));
      t.after(() => rmSync(tmp, { recursive: true, force: true }));
      return runInProcess(
        tmp,
        `swapped-rollback-${field}${hold}`,
        "rollback",
        t.signal
      ).then(({ status, stderr, trace }) => {
        const calls = trace.split("\n").filter(Boolean);
        const applied = calls.filter((line) => line.includes('"apply"'));
        assert.equal(applied.length, applies, "unexpected rollback apply");
        assert.ok(
          applied.every((line) => line.includes("--dry-run=server")),
          "unexpected rollback write"
        );
        assert.doesNotMatch(
          trace,
          /"rollout"|"delete"|"wait"|"patch","(?:statefulset|deployment)\//u
        );
        assert.equal(status, 1, stderr);
        const patch = calls.findLast((line) =>
          line.includes('"patch","configmap"')
        );
        assert.ok(patch, "expected a failed rollback outcome");
        const { argv } = JSON.parse(patch);
        const { data } = JSON.parse(argv[argv.indexOf("-p") + 1]);
        const outcome = JSON.parse(data.outcome);
        assert.equal(outcome.state, "failed");
        assert.equal(
          outcome.message,
          "Kubernetes returned a different workload than the one requested. The workload was not changed."
        );
        assert.doesNotMatch(outcome.message + stderr, /fixture-hold|cutover/u);
      });
    });
  }
}

// Fixture scenarios that return a complete live Hermes StatefulSet.
const hermesScenario = {
  deploy: {
    absent: "hermes-deploy-released-running",
    held: "hermes-deploy-held",
  },
  rollback: {
    absent: "hermes-rollback-zero",
    held: "hermes-rollback-zero-held",
  },
} as const;

const withHermesAnnotation =
  (key: string, value: string): HermesLiveMutation =>
  (live) => ({
    ...live,
    metadata: {
      ...live.metadata,
      annotations: {
        ...(live.metadata.annotations as Record<string, string>),
        [key]: value,
      },
    },
  });

const annotationValue = "fixture-annotation-value";
const invalidHermesResponses: [string, HermesLiveMutation, string?][] = [
  ...(["apiVersion", "kind"] as const).flatMap((key) =>
    [
      ["missing", undefined],
      ["wrong type", 1],
      ["wrong value", key === "apiVersion" ? "apps/v9" : "Deployment"],
    ].map(([label, value]): [string, HermesLiveMutation] => [
      `${key}: ${label}`,
      (live) => ({ ...live, [key]: value }),
    ])
  ),
  ...(
    [
      ["namespace", "default"],
      ["name", "other"],
      ["uid", " \t"],
    ] as const
  ).flatMap(([key, wrong]) =>
    [
      ["missing", undefined],
      ["wrong type", 1],
      ["wrong value", wrong],
    ].map(([label, value]): [string, HermesLiveMutation] => [
      `metadata.${key}: ${label}`,
      (live) => ({ ...live, metadata: { ...live.metadata, [key]: value } }),
    ])
  ),
  ...(
    [
      ["deletionTimestamp", ["2026-01-01T12:00:00Z", "", 1, null]],
      ["annotations", [[], "text", 1, null]],
    ] as const
  ).flatMap(([key, values]) =>
    values.map((value): [string, HermesLiveMutation] => [
      `metadata.${key}: ${JSON.stringify(value)}`,
      (live) => ({ ...live, metadata: { ...live.metadata, [key]: value } }),
    ])
  ),
  [
    "annotation value must be a string",
    (live) => ({
      ...live,
      metadata: {
        ...live.metadata,
        annotations: { other: { note: annotationValue } },
      },
    }),
    'expected steady Hermes metadata and a string annotation map: invalid field at ["annotations","other"]',
  ],
  ...[
    hermesHoldAnnotation.replace("legacy", "leg\uFFFDcy"),
    "",
    "a/b/c",
    "a..b/key",
    `${"a".repeat(254)}/key`,
    "a".repeat(64),
    "-bad",
    "bad-",
  ].map((key): [string, HermesLiveMutation, string] => [
    `annotation key: ${JSON.stringify(key)}`,
    withHermesAnnotation(key, annotationValue),
    key.includes("\uFFFD")
      ? `Unicode replacement character in metadata key: ${JSON.stringify(key)}`
      : `invalid Kubernetes annotation key: ${JSON.stringify(key)}`,
  ]),
  ...[
    "Deployer.Homelab/hermes-legacy-hold",
    "deployer.homelab/Hermes-Legacy-Hold",
  ].map((key): [string, HermesLiveMutation, string] => [
    `case-only hold key: ${key}`,
    withHermesAnnotation(key, annotationValue),
    `case-only mismatch for Hermes hold annotation key: ${JSON.stringify(key)}`,
  ]),
  [
    "replacement character in annotation value",
    withHermesAnnotation("example.com/note", `${annotationValue}\uFFFD`),
    'Unicode replacement character in metadata value at key: "example.com/note"',
  ],
  [
    "replacement character in a nested metadata key",
    (live) => ({
      ...live,
      metadata: {
        ...live.metadata,
        managedFields: [{ fieldsV1: { "f:broken\uFFFD": {} } }],
      },
    }),
    'Unicode replacement character in metadata key: "f:broken\uFFFD"',
  ],
  [
    "replacement character in a metadata label",
    (live) => ({
      ...live,
      metadata: { ...live.metadata, labels: { app: "hermes\uFFFD" } },
    }),
    'Unicode replacement character in metadata value at key: "app"',
  ],
  ["incomplete object", () => ({ metadata: {} })],
  [
    "List wrapper",
    (live) => ({ apiVersion: "v1", kind: "List", items: [live] }),
  ],
];

for (const [label, mutate, diagnostic] of invalidHermesResponses) {
  for (const worker of ["deploy", "rollback"] as const) {
    test(`legacy Hermes ${worker} rejects live response: ${label}`, (t) => {
      const tmp = mkdtempSync(path.join(tmpdir(), "deployer-hermes-identity-"));
      t.after(() => rmSync(tmp, { recursive: true, force: true }));
      return runInProcess(
        tmp,
        hermesScenario[worker].absent,
        worker,
        t.signal,
        undefined,
        undefined,
        mutate
      ).then(({ status, stderr, trace }) => {
        const workloadMutation =
          /"apply"|"reconcile"|"rollout"|"delete"|"patch","statefulset\/hermes"/u.test(
            trace
          );
        assert.equal(workloadMutation, false, "unexpected workload mutation");
        assert.equal(status, 1, stderr);
        if (worker === "deploy") {
          assert.match(
            stderr,
            /cannot verify legacy Hermes hold; applying nothing/u
          );
          assert.doesNotMatch(trace, /"diff"/u);
        } else {
          assert.ok(
            /"patch","configmap"[^\n]+Could not verify the legacy Hermes hold\./u.test(
              trace
            ),
            "expected a failed rollback outcome explaining the hold read error"
          );
        }
        if (diagnostic) {
          let output = stderr;
          if (worker === "rollback") {
            const patch = trace
              .split("\n")
              .findLast((line) => line.includes('"patch","configmap"'));
            assert.ok(patch);
            const { argv } = JSON.parse(patch);
            const { data } = JSON.parse(argv[argv.indexOf("-p") + 1]);
            output = JSON.parse(data.outcome).message;
          }
          assert.ok(
            output.includes(diagnostic),
            `missing diagnostic: ${diagnostic}`
          );
          assert.ok(
            !output.includes(annotationValue),
            "annotation value leaked"
          );
        }
      });
    });
  }
}

for (const key of [
  "Example.COM/note",
  "UpperCase123",
  "example.com/Uppercase_Is_OK_123",
  "My.Example.COM/My_Key-1.2",
  "UPPER/lower",
  "a.B-c.d/Name",
  "\u0130.Example/\u212Aey",
]) {
  for (const worker of ["deploy", "rollback"] as const) {
    for (const hold of ["absent", "held"] as const) {
      test(`legacy Hermes ${worker} accepts annotation ${key} when ${hold}`, (t) => {
        const tmp = mkdtempSync(path.join(tmpdir(), "deployer-hermes-key-"));
        t.after(() => rmSync(tmp, { recursive: true, force: true }));
        return runInProcess(
          tmp,
          hermesScenario[worker][hold],
          worker,
          t.signal,
          undefined,
          undefined,
          withHermesAnnotation(key, "healthy")
        ).then(({ status, stderr, stdout, trace }) => {
          if (worker === "deploy") {
            assert.equal(status, 0, stderr);
            if (hold === "held") {
              assert.match(stdout, /holding agents\/statefulset\/hermes/u);
              assert.doesNotMatch(trace, /"reconcile","regular"[^\n]+hermes/u);
            } else {
              assert.match(trace, /"reconcile","regular"[^\n]+hermes/u);
            }
          } else if (hold === "held") {
            assert.equal(status, 1, stderr);
            assert.match(trace, /Legacy Hermes is held/u);
            assert.doesNotMatch(trace, /"apply"/u);
          } else {
            assert.equal(status, 0, stderr);
            assert.match(trace, /"apply"/u);
          }
        });
      });
    }
  }
}

for (const [scenario, expected] of [
  ["unchanged", "healthy"],
  ["image", "deferred"],
  ["security", "deferred"],
  ["expired", "deferred"],
  ["unreadable", "deferred"],
  ["consumed", "deferred"],
  ["conflict", "deferred"],
  ["approved", "healthy"],
  ["startup", "reconciled"],
] as const) {
  test(`Work T3 deploy gate: ${scenario}`, (t) => {
    const tmp = mkdtempSync(path.join(tmpdir(), "deployer-work-"));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    return runInProcess(
      tmp,
      `work-deploy-${scenario}`,
      "deploy",
      t.signal,
      workFixtureTime
    ).then(({ status, stderr, stdout, trace }) => {
      assert.equal(status, scenario === "startup" ? 1 : 0, stderr);
      assert.match(trace, /"reconcile","regular"[^\n]+Deployment/u);
      assert.match(trace, /"reconcile","desktop"[^\n]+t3code-desktop/u);
      assert.match(trace, /"checkout","-q","3{40}"/u);
      assert.match(trace, /"apply"[^\n]*"--dry-run=server"[^\n]*sha256:3{64}/u);
      const patchState = trace
        .split("\n")
        .filter(
          (line) =>
            line.includes('"patch","configmap"') &&
            line.includes("deployer.homelab/pass")
        );
      assert.ok(patchState.at(-1)?.includes(expected), trace);
      const applied = scenario === "approved" || scenario === "startup";
      assert.equal(trace.includes('"reconcile","workT3code"'), applied, trace);
      const healthPatch = /"patch","statefulset\/work-t3code"/u;
      if (applied) {
        const claimedAt = trace.indexOf("work-t3code-maintenance-consumed");
        assert.ok(
          claimedAt !== -1 &&
            claimedAt < trace.indexOf('"reconcile","workT3code"'),
          trace
        );
        assert.ok(patchState.at(-2)?.includes("reconciled"), trace);
      }
      if (expected === "deferred") {
        assert.match(stdout, /deferring work\/statefulset\/work-t3code/u);
        assert.doesNotMatch(
          trace,
          /"rollout","status","statefulset\/work-t3code"/u
        );
      }
      assert.equal(healthPatch.test(trace), expected === "healthy", trace);
    });
  });
}

const rollbackOutcome = (trace: string) => {
  const patch = trace
    .split("\n")
    .findLast((line) => line.includes('"patch","configmap"'));
  assert.ok(patch, "expected a recorded rollback outcome");
  const { argv } = JSON.parse(patch);
  const { data } = JSON.parse(argv[argv.indexOf("-p") + 1]);
  return JSON.parse(data.outcome);
};
const writeUnverified =
  "The rollback write was sent, but Kubernetes then answered with something other than the requested workload, so the result could not be verified. Check the workload before retrying.";
const workloadPatch = /"patch","(?:statefulset|deployment)\//u;
const identityFields = ["apiVersion", "kind", "namespace", "name"] as const;
// Every way an answer can match (m), omit (a), contradict (c) or null (n)
// apiVersion, kind, namespace and name, in that order, except the fully
// matching answer, plus a kind in another casing (k).
const identityStates = ["m", "a", "c", "n"] as const;
const identityShapes = [
  ...identityStates
    .flatMap((apiVersion) =>
      identityStates.flatMap((kind) =>
        identityStates.flatMap((namespace) =>
          identityStates.map(
            (name) => `id${apiVersion}${kind}${namespace}${name}`
          )
        )
      )
    )
    .filter((shape) => shape !== "idmmmm"),
  "idmkmm",
];
// Only a field that is left out keeps an answer from being another object.
const contradictsRequest = (shape: string) => /[ckn]/u.test(shape.slice(2));
const identityCases = [...identityFields, ...identityShapes];
// A pod list item may carry any name, so only its other fields vary.
const podCases = [
  "kind",
  "namespace",
  "name",
  ...identityShapes.filter((shape) => shape.endsWith("m")),
];

// Once the write is sent, every later response still has to name the requested
// workload before it may steer a wait, a pod delete or the history patch.
for (const [stage, fields, forbidden] of [
  ["write", identityCases, /"wait"|"delete"|"rollout"/u],
  ["read", identityCases, /"delete"|"rollout"/u],
  ["pods", podCases, /"delete"|"rollout"/u],
  ["confirm", identityCases, /"never"/u],
] as const) {
  for (const field of fields) {
    test(`rollback stops when a response after the write is not the requested workload: ${stage} ${field}`, (t) => {
      const tmp = mkdtempSync(path.join(tmpdir(), "rollback-unverified-"));
      t.after(() => rmSync(tmp, { recursive: true, force: true }));
      return runInProcess(
        tmp,
        `stateful-unverified-${stage}-${field}`,
        "rollback",
        t.signal
      ).then(({ status, stderr, trace }) => {
        assert.doesNotMatch(trace, forbidden);
        assert.doesNotMatch(trace, workloadPatch);
        if (stage === "confirm") {
          // The last read comes after recovery, so pods may already be gone.
          assert.match(trace, /"delete","--raw"/u);
          assert.match(trace, /"rollout","status"/u);
        }
        assert.equal(status, 1, stderr);
        const outcome = rollbackOutcome(trace);
        assert.equal(outcome.state, "failed");
        assert.equal(outcome.message, writeUnverified);
        assert.doesNotMatch(
          outcome.message + stderr,
          /fixture-other|apps\/v9|app-uid/u
        );
      });
    });
  }
}

test("rollback treats a write answered with another UID as unverified", (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), "rollback-unverified-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  return runInProcess(
    tmp,
    "stateful-unverified-write-uid",
    "rollback",
    t.signal
  ).then(({ status, stderr, trace }) => {
    assert.doesNotMatch(trace, /"wait"|"delete"|"rollout"/u);
    assert.doesNotMatch(trace, workloadPatch);
    assert.equal(status, 1, stderr);
    const outcome = rollbackOutcome(trace);
    assert.equal(outcome.state, "failed");
    assert.equal(outcome.message, writeUnverified);
    assert.doesNotMatch(outcome.message + stderr, /replacement|app-uid/u);
  });
});

test("rollback does not write when the dry run answers with another UID", (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), "rollback-unverified-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  return runInProcess(
    tmp,
    "stateful-unverified-dry-run-uid",
    "rollback",
    t.signal
  ).then(({ status, stderr, trace }) => {
    const applied = trace
      .split("\n")
      .filter((line) => line.includes('"apply"'));
    assert.equal(applied.length, 1, "unexpected rollback write");
    assert.doesNotMatch(trace, /"wait"|"delete"|"rollout"/u);
    assert.doesNotMatch(trace, workloadPatch);
    assert.equal(status, 1, stderr);
    const outcome = rollbackOutcome(trace);
    assert.equal(outcome.state, "failed");
    assert.equal(
      outcome.message,
      "Kubernetes returned a different workload than the one requested. The workload was not changed."
    );
  });
});

// The regular worker applies manifests from git, but live reads still steer the
// revision it keeps, the history patch and the Work approval.
for (const field of identityCases) {
  test(`deploy stops before recording a rollout read from another workload: ${field}`, (t) => {
    const tmp = mkdtempSync(path.join(tmpdir(), "deployer-unverified-"));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    return runInProcess(
      tmp,
      `unverified-sync-${field}`,
      "deploy",
      t.signal
    ).then(({ status, stderr, trace }) => {
      assert.equal(status, 1, stderr);
      assert.doesNotMatch(trace, /"rollout"/u);
      assert.doesNotMatch(trace, workloadPatch);
      assert.match(
        stderr,
        /Kubernetes returned a different workload than agents\/deployment\/app; not recording its rollout/u
      );
      assert.doesNotMatch(stderr, /fixture-other|apps\/v9|app-uid/u);
    });
  });

  test(`deploy patches no history when the read after the rollout wait is another workload: ${field}`, (t) => {
    const tmp = mkdtempSync(path.join(tmpdir(), "deployer-unverified-"));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    return runInProcess(
      tmp,
      `unverified-resync-${field}`,
      "deploy",
      t.signal
    ).then(({ status, stderr, trace }) => {
      assert.equal(status, 1, stderr);
      assert.match(trace, /"rollout","status","deployment\/app"/u);
      assert.doesNotMatch(trace, workloadPatch);
      assert.match(
        stderr,
        /Kubernetes returned a different workload than agents\/deployment\/app; not recording its rollout/u
      );
      assert.doesNotMatch(stderr, /fixture-other|apps\/v9|app-uid/u);
    });
  });

  test(`deploy applies nothing when the live read is another workload: ${field}`, (t) => {
    const tmp = mkdtempSync(path.join(tmpdir(), "deployer-unverified-"));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    return runInProcess(
      tmp,
      `unverified-live-${field}`,
      "deploy",
      t.signal
    ).then(({ status, stderr, trace }) => {
      assert.equal(status, 1, stderr);
      assert.doesNotMatch(trace, /"diff"|"reconcile"|"apply"|"rollout"/u);
      assert.doesNotMatch(trace, workloadPatch);
      assert.match(
        stderr,
        /Kubernetes returned a different workload than agents\/deployment\/app; applying nothing/u
      );
      assert.doesNotMatch(stderr, /fixture-other|apps\/v9|app-uid/u);
    });
  });

  test(`deploy applies nothing when the pass record comes from another object: ${field}`, (t) => {
    const tmp = mkdtempSync(path.join(tmpdir(), "deployer-unverified-"));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    return runInProcess(
      tmp,
      `unverified-queue-${field}`,
      "deploy",
      t.signal
    ).then(({ status, stderr, trace }) => {
      assert.equal(status, 1, stderr);
      assert.doesNotMatch(
        trace,
        /"clone"|"diff"|"reconcile"|"apply"|"rollout"|"patch"/u
      );
      assert.match(
        stderr,
        /Kubernetes returned something other than the rollback queue/u
      );
    });
  });

  for (const stage of ["work", "projected"] as const) {
    // An answer with no contradicting field is only unverified, so Work still
    // waits for its approval instead of stopping the pass.
    const contradicts = !field.startsWith("id") || contradictsRequest(field);
    test(`Work T3 deploy ${contradicts ? "spends no approval when" : "still needs approval when no field contradicts and"} the ${stage} answer is not the requested workload: ${field}`, (t) => {
      const tmp = mkdtempSync(path.join(tmpdir(), "deployer-work-"));
      t.after(() => rmSync(tmp, { recursive: true, force: true }));
      return runInProcess(
        tmp,
        `work-deploy-unverified-${stage}-${field}-approved`,
        "deploy",
        t.signal,
        workFixtureTime
      ).then(({ status, stderr, trace }) => {
        const stopped =
          /Kubernetes returned a different workload than work\/statefulset\/work-t3code; applying nothing to it/u;
        if (!contradicts) {
          assert.doesNotMatch(stderr, stopped);
          assert.match(trace, /"patch","configmap".*maintenance-consumed/u);
          assert.match(trace, /"reconcile","workT3code"/u);
          return;
        }
        assert.equal(status, 1, stderr);
        assert.doesNotMatch(trace, /"reconcile","workT3code"/u);
        assert.doesNotMatch(
          trace,
          /"patch","configmap".*maintenance-consumed/u
        );
        assert.match(stderr, stopped);
      });
    });
  }

  for (const stage of ["queue", "approval", "claim"] as const) {
    test(`Work T3 deploy stops when the approval ${stage === "approval" ? "queue read after the pass record" : stage} is another object: ${field}`, (t) => {
      const tmp = mkdtempSync(path.join(tmpdir(), "deployer-work-"));
      t.after(() => rmSync(tmp, { recursive: true, force: true }));
      return runInProcess(
        tmp,
        `work-deploy-unverified-${stage}-${field}-approved`,
        "deploy",
        t.signal,
        workFixtureTime
      ).then(({ status, stderr, trace }) => {
        assert.equal(status, 1, stderr);
        assert.doesNotMatch(trace, /"reconcile","workT3code"/u);
        assert.doesNotMatch(trace, /"patch","statefulset\/work-t3code"/u);
        assert.match(
          stderr,
          /Kubernetes returned something other than the rollback queue/u
        );
      });
    });
  }
}

// The pass record is only used when its annotations can be read, but an answer
// with unreadable ones that names another object still stops the pass.
for (const shape of identityShapes) {
  const contradicts = contradictsRequest(shape);
  test(`deploy ${contradicts ? "applies nothing" : "runs without a pass record"} when an unreadable queue answer ${contradicts ? "contradicts" : "omits part of"} the queue identity: ${shape}`, (t) => {
    const tmp = mkdtempSync(path.join(tmpdir(), "deployer-unverified-"));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    return runInProcess(
      tmp,
      `unverified-queue-${shape}b`,
      "deploy",
      t.signal
    ).then(({ status, stderr, trace }) => {
      const stopped =
        /Kubernetes returned something other than the rollback queue/u;
      if (!contradicts) {
        assert.doesNotMatch(stderr, stopped);
        assert.match(trace, /"reconcile"/u);
        return;
      }
      assert.equal(status, 1, stderr);
      assert.doesNotMatch(
        trace,
        /"clone"|"diff"|"reconcile"|"apply"|"rollout"|"patch"/u
      );
      assert.match(stderr, stopped);
    });
  });
}

// The rollback's first live read and its dry-run answer, over every shape.
for (const [stage, forbidden] of [
  ["sync", /"apply"/u],
  ["dry-run", /"wait"|"delete"|"rollout"/u],
] as const) {
  for (const shape of identityShapes) {
    test(`rollback writes nothing when the ${stage === "sync" ? "live read" : "dry run"} is not the requested workload: ${shape}`, (t) => {
      const tmp = mkdtempSync(path.join(tmpdir(), "rollback-unverified-"));
      t.after(() => rmSync(tmp, { recursive: true, force: true }));
      return runInProcess(
        tmp,
        `stateful-unverified-${stage}-${shape}`,
        "rollback",
        t.signal
      ).then(({ status, stderr, trace }) => {
        assert.equal(status, 1, stderr);
        assert.doesNotMatch(trace, forbidden);
        assert.doesNotMatch(trace, workloadPatch);
        assert.ok(
          trace
            .split("\n")
            .filter((line) => line.includes('"apply"'))
            .every((line) => line.includes("--dry-run=server")),
          "unexpected rollback write"
        );
        const outcome = rollbackOutcome(trace);
        assert.equal(outcome.state, "failed");
        assert.equal(
          outcome.message,
          "Kubernetes returned a different workload than the one requested. The workload was not changed."
        );
      });
    });
  }
}

for (const [stage, fields] of [
  ["queue", identityCases],
  ["schedule", identityCases],
] as const) {
  for (const field of fields) {
    test(`rollback stops before any change when a control response is not the requested object: ${stage} ${field}`, (t) => {
      const tmp = mkdtempSync(path.join(tmpdir(), "rollback-unverified-"));
      t.after(() => rmSync(tmp, { recursive: true, force: true }));
      return runInProcess(
        tmp,
        `stateful-unverified-${stage}-${field}`,
        "rollback",
        t.signal
      ).then(({ status, stderr, trace }) => {
        assert.doesNotMatch(trace, /"apply"|"wait"|"delete"|"rollout"/u);
        assert.doesNotMatch(trace, workloadPatch);
        assert.equal(status, 1, stderr);
        if (stage === "queue") {
          assert.doesNotMatch(trace, /"patch"/u);
          assert.match(
            stderr,
            /Kubernetes returned something other than the rollback queue/u
          );
        } else {
          assert.equal(rollbackOutcome(trace).state, "failed");
        }
      });
    });
  }
}

for (const field of ["name", ...identityShapes]) {
  test(`Work T3 rollback stops when the approval claim answers with another object: ${field}`, (t) => {
    const tmp = mkdtempSync(path.join(tmpdir(), "rollback-work-"));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    return runInProcess(
      tmp,
      `work-rollback-unverified-claim-${field}-approved`,
      "rollback",
      t.signal,
      workFixtureTime
    ).then(({ status, stderr, trace }) => {
      assert.equal(status, 1, stderr);
      assert.ok(
        trace
          .split("\n")
          .filter((line) => line.includes('"apply"'))
          .every((line) => line.includes("--dry-run=server")),
        "unexpected rollback write"
      );
      assert.doesNotMatch(trace, /"wait"|"delete"|"rollout"/u);
      assert.doesNotMatch(trace, workloadPatch);
      assert.match(
        stderr,
        /Kubernetes returned something other than the rollback queue/u
      );
    });
  });
}

for (const [scenario, allowed] of [
  ["missing", false],
  ["consumed", false],
  ["resumed", false],
  ["approved", true],
  ["break-glass", true],
] as const) {
  test(`Work T3 rollback gate: ${scenario}`, (t) => {
    const tmp = mkdtempSync(path.join(tmpdir(), "rollback-work-"));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    return runInProcess(
      tmp,
      `work-rollback-${scenario}`,
      "rollback",
      t.signal,
      workFixtureTime
    ).then(({ status, stderr, trace }) => {
      assert.equal(status, allowed ? 0 : 1, stderr);
      const realApply = trace
        .split("\n")
        .find(
          (line) =>
            line.includes('"work","apply"') &&
            !line.includes("--dry-run=server")
        );
      assert.equal(realApply !== undefined, allowed, trace);
      if (allowed) {
        assert.ok(
          realApply &&
            trace.indexOf("work-t3code-maintenance-consumed") <
              trace.indexOf(realApply),
          trace
        );
        assert.match(trace, /"rollout","status","statefulset\/work-t3code"/u);
      } else {
        assert.match(
          trace,
          /Work T3 rollback needs an open, unused maintenance approval/u
        );
        assert.doesNotMatch(
          trace,
          /"delete"|"patch","statefulset\/work-t3code"/u
        );
      }
    });
  });
}

// The README's regular-worker table, row by row: the order of the steps that
// change something or wait, for an answer that is another object at each stage.
const stageSteps = (trace: string) =>
  trace
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const { argv, tool } = JSON.parse(line) as {
        argv: string[];
        tool: string;
      };
      const args = argv.filter((arg) => !arg.startsWith("-"));
      const [first = "", second = "", third = "", fourth = ""] = args;
      if (tool === "alchemy") {
        return `reconcile ${second}`;
      }
      if (tool === "git") {
        return first === "clone" ? "clone" : "";
      }
      if (tool !== "kubectl" || first === "kustomize") {
        return "";
      }
      if (first === "diff") {
        return "diff";
      }
      if (third === "configmap") {
        const claim = line.includes("maintenance-consumed") ? " claim" : "";
        return `${second} queue${claim}`;
      }
      if (second === "apply") {
        return "dry-run work";
      }
      return second === "rollout" ? `rollout ${fourth}` : `${second} ${third}`;
    })
    .filter((step) => step !== "");
const rolloutOf = (...names: string[]) => [
  ...names.map((name) => `get ${name}`),
  ...names.map((name) => `rollout ${name}`),
  ...names.map((name) => `get ${name}`),
  ...names.map((name) => `patch ${name}`),
];
const app = "deployment/app";
const desktop = "statefulset/t3code-desktop";
const workSet = "statefulset/work-t3code";
// The forward-only check lists the live revisions of every namespace the
// deployer writes workloads to, right after the clone.
const liveRevisions = [
  "get deployments,statefulsets",
  "get statefulsets",
  "get deployments",
];
const opened = [
  "get queue",
  "patch queue",
  "clone",
  ...liveRevisions,
  `get ${app}`,
];
const regular = [...opened, "diff", "reconcile regular"];
const batches = [...regular, `get ${desktop}`, "diff", "reconcile desktop"];
const workRead = [...batches, `get ${workSet}`, "dry-run work"];
const stageRows: readonly [string, string, readonly string[]][] = [
  ["pass-record queue read", "unverified-queue-kind", ["get queue"]],
  [
    "kept-revision read of the regular batch",
    "unverified-live-kind",
    [...opened, "patch queue"],
  ],
  [
    "kept-revision read of the desktop batch",
    "work-deploy-unverified-desktop-kind-approved",
    [
      ...regular,
      `get ${desktop}`,
      `get ${workSet}`,
      "dry-run work",
      "get queue",
      "patch queue claim",
      "reconcile workT3code",
      "patch queue",
      ...rolloutOf(app, workSet),
      "patch queue",
    ],
  ],
  [
    "Work read",
    "work-deploy-unverified-work-kind-approved",
    [...workRead, ...rolloutOf(app, desktop), "patch queue"],
  ],
  [
    "Work dry-run answer",
    "work-deploy-unverified-projected-kind-approved",
    [...workRead, ...rolloutOf(app, desktop), "patch queue"],
  ],
  [
    "approval queue read",
    "work-deploy-unverified-approval-kind-approved",
    [...workRead, "get queue", ...rolloutOf(app, desktop), "patch queue"],
  ],
  [
    "approval claim answer",
    "work-deploy-unverified-claim-kind-approved",
    [
      ...workRead,
      "get queue",
      "patch queue claim",
      ...rolloutOf(app, desktop),
      "patch queue",
    ],
  ],
  [
    "first rollout read",
    "unverified-sync-kind",
    [...regular, `get ${app}`, "patch queue"],
  ],
  [
    "read after the rollout wait",
    "unverified-resync-kind",
    [...regular, `get ${app}`, `rollout ${app}`, `get ${app}`, "patch queue"],
  ],
];
for (const [stage, scenario, steps] of stageRows) {
  test(`deploy runs exactly the documented steps when the ${stage} is another object`, (t) => {
    const tmp = mkdtempSync(path.join(tmpdir(), "deployer-stage-"));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    return runInProcess(
      tmp,
      scenario,
      "deploy",
      t.signal,
      workFixtureTime
    ).then(({ status, stderr, trace }) => {
      assert.equal(status, 1, stderr);
      assert.deepEqual(stageSteps(trace), steps);
    });
  });
}
