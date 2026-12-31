import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { expect, it } from "@effect/vitest";
import { Process } from "@homelab/process";
import type { CommandSpec } from "@homelab/process/command";
import { Effect, Fiber, Layer, Ref, Schema } from "effect";
import { TestClock } from "effect/testing";
import { build } from "esbuild";
import { afterAll, beforeAll, vi } from "vitest";

import { census, kubectl } from "../src/census.ts";
import {
  drill,
  endpoints,
  HttpProbe,
  probe,
  recoveryState,
  Timeline,
} from "../src/timeline.ts";

const cli = fileURLToPath(new URL("../src/main.ts", import.meta.url));
let bundleDir: string | undefined;
let bundle: string;
beforeAll(() => {
  bundleDir = mkdtempSync(path.join(tmpdir(), "failover-drill-cli-"));
  bundle = path.join(bundleDir, "main.mjs");
  return build({
    bundle: true,
    entryPoints: [cli],
    format: "esm",
    outfile: bundle,
    platform: "node",
    target: "node24",
  });
});
afterAll(() => {
  if (bundleDir !== undefined) {
    rmSync(bundleDir, { force: true, recursive: true });
  }
});

const readableFile = fileURLToPath(new URL("../package.json", import.meta.url));
const runCli = (entry: string, kubeconfig: string, ...args: string[]) =>
  spawnSync(process.execPath, [entry, ...args], {
    encoding: "utf-8",
    env: { ...process.env, KUBECONFIG: kubeconfig },
  });

it.effect("does not count a 200 response with a failed body", () =>
  Effect.gen(function* failedHttpBody() {
    const response = new Response(
      new ReadableStream({
        start: (controller) =>
          controller.error(new Error("response interrupted")),
      })
    );
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(response);
    try {
      const http = yield* HttpProbe;
      expect(response.status).toBe(200);
      expect(yield* http.check("http://localhost")).toBe(false);
    } finally {
      fetch.mockRestore();
    }
  }).pipe(Effect.provide(HttpProbe.layer))
);

it.each([
  "",
  `${readableFile}/missing`,
  fileURLToPath(new URL("..", import.meta.url)),
])("refuses a kubeconfig that is not a readable file (%s)", (file) => {
  const result = runCli(bundle, file, "census");
  expect(result.status).toBe(2);
  expect(result.stdout).toBe("");
  expect(result.stderr).toBe(
    "FAIL: set KUBECONFIG explicitly to a readable kubeconfig file for the intended cluster\n"
  );
});

it("refuses pod mode without explicit deletion confirmation", () => {
  const result = runCli(
    cli,
    readableFile,
    "pod",
    "test",
    "app=canary",
    "http://localhost"
  );
  expect(result.status).toBe(1);
  expect(result.stderr).toBe("FAIL: pod requires --confirm-delete\n");
});

it("reports missing local kubectl as an API error, not an unreachable API", () => {
  const result = spawnSync(process.execPath, [bundle, "desktop-off"], {
    encoding: "utf-8",
    env: { ...process.env, KUBECONFIG: readableFile, PATH: bundleDir },
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toBe("");
  expect(JSON.parse(result.stdout)).toEqual({
    message: "cannot start kubectl; check that it is installed and on PATH",
    status: "api-error",
  });
});

it.each([
  [["--help"], "{census,pod,node,desktop-off}"],
  [["-h"], "{census,pod,node,desktop-off}"],
  [["census", "--help"], "failover-drill census"],
  [["pod", "--help"], "--confirm-delete"],
  [["node", "-h"], "<node> <namespace>"],
  [["desktop-off", "--help"], "desktop-off [core-app ...]"],
] as const)("prints usage without a kubeconfig for %j", (args, usage) => {
  const result = runCli(bundle, "", ...args);
  expect(result.status).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.stdout).toMatch(/^usage: failover-drill/u);
  expect(result.stdout).toContain(usage);
});

it.each([
  [
    ["pod", "test", "app=canary", "http://user@localhost", "--confirm-delete"],
    "URL must be HTTP(S) without embedded credentials",
  ],
  [
    ["pod", "test", "   ", "http://localhost", "--confirm-delete"],
    "timeout must be positive and selector must not be empty",
  ],
  [
    [
      "pod",
      "test",
      "app=canary",
      "http://localhost",
      "--timeout=1.5",
      "--confirm-delete",
    ],
    "timeout must be positive and selector must not be empty",
  ],
  [
    ["pod", "Test", "app=canary", "http://localhost", "--confirm-delete"],
    "invalid namespace",
  ],
  [
    ["node", "Bad", "test", "app=canary", "http://localhost"],
    "invalid node name",
  ],
] as const)("refuses invalid drill arguments %j", (args, message) => {
  const result = runCli(bundle, readableFile, ...args);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(`FAIL: ${message}`);
});

const time = "2026-01-01T00:00:00Z";
const pod = (uid: string, nodeName: string, terminating = false) => ({
  metadata: {
    name: "canary",
    namespace: "test",
    uid,
    ownerReferences: [{ uid: "controller", controller: true }],
    ...(terminating ? { deletionTimestamp: time } : {}),
  },
  spec: {
    nodeName,
    containers: [
      {
        name: "canary",
        image: "example/canary:v1",
        imagePullPolicy: "IfNotPresent",
      },
    ],
  },
  status: {
    conditions: [
      { type: "Ready", status: "True" },
      { type: "PodScheduled", status: "True" },
    ],
    containerStatuses: [
      { state: { running: { startedAt: "2026-01-01T00:00:03Z" } } },
    ],
  },
});
const service = (uid: string, ready = true, terminating = false) => ({
  metadata: { labels: { "kubernetes.io/service-name": "canary" } },
  endpoints: [{ targetRef: { uid }, conditions: { ready, terminating } }],
});
const failureTaint = {
  key: "node.kubernetes.io/unreachable",
  effect: "NoExecute",
};
const node = (ready: "True" | "Unknown") => ({
  metadata: { name: "worker" },
  spec: { taints: ready === "True" ? [] : [failureTaint] },
  status: { conditions: [{ type: "Ready", status: ready }] },
});

const success = (payload: unknown) => ({
  command: "kubectl" as const,
  exitCode: 0,
  stderr: "",
  stdout: JSON.stringify(payload),
});
const failure = (stderr: string) => ({
  command: "kubectl" as const,
  exitCode: 1,
  stderr,
  stdout: "",
});
const forbidden = failure("Error from server (Forbidden): no access");
const items = (...entries: readonly unknown[]) => success({ items: entries });

it.effect(
  "censuses live leases, tolerations and image policy; sorts pods by node and name",
  () =>
    Effect.gen(function* liveCensus() {
      const target = pod("old", "worker");
      const tolerations = [
        { ...failureTaint, tolerationSeconds: 300 },
        { operator: "Exists" },
        { key: "node.kubernetes.io/not-ready", effect: "NoSchedule" },
      ];
      const fixtures = new Map([
        [
          "leases",
          items({ metadata: { name: "worker" }, spec: { renewTime: time } }),
        ],
        ["nodes", items({ metadata: { name: "worker" }, spec: {} })],
        [
          "pods",
          items(
            { ...target, spec: { ...target.spec, tolerations } },
            {
              ...target,
              metadata: { ...target.metadata, name: "unscheduled" },
              spec: { containers: target.spec.containers },
            },
            { ...target, metadata: { ...target.metadata, name: "another" } }
          ),
        ],
      ]);
      const record = yield* census("fixture").pipe(
        Effect.provideService(Process, {
          run: ({ args }) =>
            Effect.succeed(fixtures.get(args[4] ?? "") ?? items()),
        })
      );
      expect(record.nodes).toEqual([
        {
          name: "worker",
          namespace: null,
          leaseRenewTime: time,
          roles: [],
          ready: null,
          unschedulable: false,
          allocatable: null,
          taints: [],
        },
      ]);
      expect(record.pods.map(({ name }) => name)).toEqual([
        "unscheduled",
        "another",
        "canary",
      ]);
      expect(record.pods[2]).toMatchObject({
        containers: [{ imagePullPolicy: "IfNotPresent" }],
        nodeNoExecuteTolerations: tolerations.slice(0, 2),
      });
    })
);

it.effect(
  "notes only forbidden optional resources in an otherwise empty census",
  () =>
    Effect.gen(function* optionalCensus() {
      const record = yield* census("fixture").pipe(
        Effect.provideService(Process, {
          run: ({ args }) =>
            Effect.succeed(
              ["leases", "storageclasses"].includes(args[4] ?? "")
                ? forbidden
                : items()
            ),
        })
      );
      expect(record).toEqual({
        nodes: [],
        workloads: [],
        pods: [],
        pdbs: [],
        storageClasses: [],
        pvcs: [],
        pvs: [],
        skipped: [
          { resource: "leases", reason: "forbidden" },
          { resource: "storageclasses", reason: "forbidden" },
        ],
      });
    })
);

it.effect(
  "reports node-affine local-path RWO storage alongside a claimless Deployment",
  () =>
    Effect.gen(function* storageCensus() {
      const local = {
        accessModes: ["ReadWriteOnce"],
        storageClassName: "local-path",
      };
      const nodeAffinity = {
        required: {
          nodeSelectorTerms: [
            {
              matchExpressions: [
                {
                  key: "kubernetes.io/hostname",
                  operator: "In",
                  values: ["worker"],
                },
              ],
            },
          ],
        },
      };
      const fixtures = new Map([
        [
          "deployments,statefulsets",
          items(
            {
              kind: "StatefulSet",
              metadata: { name: "database", namespace: "test" },
              spec: { replicas: 1 },
            },
            {
              kind: "Deployment",
              metadata: { name: "web", namespace: "test" },
              spec: { replicas: 2 },
            }
          ),
        ],
        [
          "storageclasses",
          items({
            metadata: { name: "local-path" },
            provisioner: "rancher.io/local-path",
          }),
        ],
        [
          "persistentvolumeclaims",
          items({
            metadata: { name: "data-database-0", namespace: "test" },
            spec: { ...local, volumeName: "database-volume" },
          }),
        ],
        [
          "persistentvolumes",
          items({
            metadata: { name: "database-volume" },
            spec: { ...local, nodeAffinity },
          }),
        ],
      ]);
      const record = yield* census("fixture").pipe(
        Effect.provideService(Process, {
          run: ({ args }) =>
            Effect.succeed(fixtures.get(args[4] ?? "") ?? items()),
        })
      );
      expect(record.workloads).toEqual([
        {
          kind: "StatefulSet",
          name: "database",
          namespace: "test",
          readyReplicas: 0,
          replicas: 1,
        },
        {
          kind: "Deployment",
          name: "web",
          namespace: "test",
          readyReplicas: 0,
          replicas: 2,
        },
      ]);
      expect(record.pvcs).toEqual([
        {
          ...local,
          name: "data-database-0",
          namespace: "test",
          volumeName: "database-volume",
        },
      ]);
      expect(record.pvs).toEqual([
        { ...local, name: "database-volume", namespace: null, nodeAffinity },
      ]);
      expect(record.storageClasses).toEqual([
        {
          name: "local-path",
          namespace: null,
          provisioner: "rancher.io/local-path",
          default: false,
          volumeBindingMode: null,
        },
      ]);
    })
);

it.effect(
  "distinguishes server Forbidden, transport failures and invalid output without leaking them",
  () =>
    Effect.gen(function* kubectlErrors() {
      const message =
        "kubectl get failed; check cluster connectivity, context and permissions";
      const cases = [
        [forbidden, "Forbidden", message],
        [
          failure("The connection to the server was refused"),
          "DrillError",
          message,
        ],
        [
          { ...success({}), stdout: "not JSON" },
          "DrillError",
          "command unavailable, timed out or returned invalid data",
        ],
      ] as const;
      for (const [result, _tag, expected] of cases) {
        const error = yield* kubectl("fixture", Schema.Unknown, [
          "get",
          "leases",
        ]).pipe(
          Effect.provideService(Process, {
            run: (spec) => {
              expect(spec).toEqual({
                command: "kubectl",
                args: [
                  "--kubeconfig",
                  "fixture",
                  "--request-timeout=5s",
                  "get",
                  "leases",
                ],
                timeoutMs: 8000,
              });
              return Effect.succeed(result);
            },
          }),
          Effect.flip
        );
        expect(error).toMatchObject({ _tag, message: expected });
      }
    })
);

const recorder = () => {
  const records: Readonly<Record<string, unknown>>[] = [];
  return {
    records,
    write: (event: Readonly<Record<string, unknown>>) =>
      Effect.sync(() => {
        records.push(event);
      }),
  };
};

const drillFixture = (
  mode: "pod" | "node",
  scenario:
    | "normal"
    | "forbidden"
    | "withdraw"
    | "late"
    | "error"
    | "rescheduled"
    | "stranded",
  http?: Layer.Layer<HttpProbe>
) => {
  const output = recorder();
  const calls: CommandSpec[] = [];
  let podReads = 0;
  let nodeReads = 0;
  let endpointReads = 0;
  let httpChecks = 0;
  const run: Process["Service"]["run"] = (spec) => {
    calls.push(spec);
    const [verb, resource] = spec.args.slice(3);
    if (verb === "delete") {
      return Effect.succeed(success({}));
    }
    if (resource === "node") {
      nodeReads += 1;
      return Effect.succeed(
        success(node(nodeReads === 1 ? "True" : "Unknown"))
      );
    }
    if (resource === "pods") {
      podReads += 1;
      if (podReads === 1) {
        return Effect.succeed(items(pod("old", "worker")));
      }
      if (
        scenario === "stranded" ||
        (scenario === "rescheduled" && podReads < 6)
      ) {
        return Effect.succeed(items(pod("old", "worker", true)));
      }
      return Effect.succeed(
        scenario === "error"
          ? forbidden
          : items(pod("old", "worker", true), pod("new", "other"))
      );
    }
    if (resource === "endpointslices") {
      endpointReads += 1;
      if (scenario === "forbidden") {
        return Effect.succeed(forbidden);
      }
      if (endpointReads === 1) {
        return Effect.succeed(items(service("old")));
      }
      if (
        (scenario === "late" || scenario === "withdraw") &&
        endpointReads === 3
      ) {
        return Effect.sleep(
          scenario === "late" ? "12 seconds" : "4 seconds"
        ).pipe(Effect.as(items(service("new", scenario !== "withdraw"))));
      }
      return Effect.succeed(
        items(service("new", scenario !== "withdraw" || endpointReads === 2))
      );
    }
    return Effect.die(new Error("unexpected kubectl resource"));
  };
  return {
    ...output,
    calls,
    checks: () => httpChecks,
    program: drill(
      "fixture",
      {
        ...(mode === "pod" ? { mode } : { mode, node: "worker" }),
        namespace: "test",
        selector: "app=canary",
        url: "http://localhost",
        timeout: 10,
      },
      output.write
    ).pipe(
      Effect.provideService(Process, { run }),
      Effect.provide(
        http ??
          Layer.succeed(HttpProbe, {
            check: () =>
              Effect.sync(() => {
                httpChecks += 1;
                return true;
              }),
          })
      )
    ),
  };
};

it.effect(
  "records the pod-kill outage window from HTTP 503 until sustained recovery",
  () =>
    Effect.gen(function* podKillOutage() {
      const fixture = drillFixture("pod", "normal", HttpProbe.layer);
      const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
        const status = fixture.calls.some(({ args }) => args[3] === "delete")
          ? 503
          : 200;
        return Promise.resolve(new Response("canary", { status }));
      });
      try {
        const fiber = yield* Effect.forkScoped(fixture.program);
        yield* TestClock.adjust("2 seconds");
        expect(
          fixture.records
            .filter(({ event, ok }) => event === "http_probe" && ok === false)
            .map(({ elapsedSeconds }) => elapsedSeconds)
        ).toEqual([1, 2]);
        fetch.mockImplementation(() =>
          Promise.resolve(new Response("canary", { status: 200 }))
        );
        yield* TestClock.adjust("5 seconds");
        yield* Fiber.join(fiber);
        const recovery = fixture.records.find(
          ({ event }) => event === "http_sustained_success"
        );
        expect(recovery).toMatchObject({
          consecutiveSamples: 3,
          elapsedSeconds: 5,
          firstSuccessAt: "1970-01-01T00:00:03.000Z",
        });
        expect(fixture.records.at(-1)).toMatchObject({ event: "complete" });
      } finally {
        fetch.mockRestore();
      }
    }).pipe(Effect.scoped)
);

it.effect(
  "waits through node loss before recording the replacement on another node",
  () =>
    Effect.gen(function* delayedRescheduling() {
      const fixture = drillFixture("node", "rescheduled");
      const fiber = yield* Effect.forkScoped(fixture.program);
      yield* TestClock.adjust("3 seconds");
      expect(fixture.records.map(({ event }) => event)).toContain(
        "node_noexecute_unreachable"
      );
      expect(fixture.records.map(({ event }) => event)).not.toContain(
        "new_pod_seen"
      );
      yield* TestClock.adjust("6 seconds");
      yield* Fiber.join(fiber);
      expect(
        fixture.records.find(({ event }) => event === "new_pod_scheduled")
      ).toMatchObject({
        elapsedSeconds: 4,
        node: "other",
      });
      expect(fixture.records.at(-1)).toMatchObject({ event: "complete" });
      expect(fixture.calls.every(({ args }) => args[3] !== "delete")).toBe(
        true
      );
    }).pipe(Effect.scoped)
);

it.effect(
  "times out and stops probing when the lost node's pod never moves",
  () =>
    Effect.gen(function* strandedPod() {
      const fixture = drillFixture("node", "stranded");
      const fiber = yield* Effect.forkScoped(fixture.program.pipe(Effect.flip));
      yield* TestClock.adjust("10 seconds");
      expect(yield* Fiber.join(fiber)).toMatchObject({
        message: "drill timed out; inspect the recorded milestones",
      });
      expect(fixture.records.at(-1)).toMatchObject({
        event: "timeout",
        elapsedSeconds: 10,
      });
      expect(fixture.records.map(({ event }) => event)).not.toContain(
        "new_pod_seen"
      );
      expect(fixture.records.map(({ event }) => event)).not.toContain(
        "complete"
      );
      const checks = fixture.checks();
      yield* TestClock.adjust("5 seconds");
      expect(fixture.checks()).toBe(checks);
    }).pipe(Effect.scoped)
);

for (const mode of ["pod", "node"] as const) {
  for (const scenario of ["normal", "forbidden"] as const) {
    it.effect(`records ordered ${mode} drill milestones (${scenario})`, () =>
      Effect.gen(function* drillEvents() {
        const fixture = drillFixture(mode, scenario);
        const fiber = yield* Effect.forkScoped(fixture.program);
        yield* TestClock.adjust("6 seconds");
        yield* Fiber.join(fiber);
        const milestones = fixture.records.filter(
          ({ event }) => event !== "http_probe"
        );
        expect(milestones.map(({ event }) => event)).toEqual([
          ...(scenario === "forbidden" ? ["skipped"] : []),
          ...(mode === "pod"
            ? ["delete_requested", "delete_accepted"]
            : ["armed", "node_ready_unknown", "node_noexecute_unreachable"]),
          "old_pod_terminating",
          "new_pod_seen",
          "new_pod_scheduled",
          "new_pod_started",
          "new_pod_ready",
          ...(scenario === "forbidden" ? [] : ["endpoint_ready"]),
          "http_sustained_success",
          "complete",
        ]);
        if (scenario === "forbidden") {
          expect(milestones[0]).toMatchObject({
            milestone: "endpoint_ready",
            reason: "forbidden",
          });
        }
        expect(milestones.at(-1)).toMatchObject({ oldPodGone: false });
        const terminating = milestones.find(
          ({ event }) => event === "old_pod_terminating"
        );
        expect(terminating).toMatchObject({ graceDeadlineAt: time });
        expect(terminating).not.toHaveProperty("sourceAt");
        expect(
          fixture.calls.filter(({ args }) => args[3] === "delete")
        ).toEqual(
          mode === "node"
            ? []
            : [
                {
                  command: "kubectl",
                  args: [
                    "--kubeconfig",
                    "fixture",
                    "--request-timeout=5s",
                    "delete",
                    "--raw",
                    "/api/v1/namespaces/test/pods/canary",
                    "-f",
                    "-",
                  ],
                  stdin:
                    '{"apiVersion":"v1","kind":"DeleteOptions","preconditions":{"uid":"old"}}',
                  timeoutMs: 8000,
                },
              ]
        );
        const after = fixture.checks();
        yield* TestClock.adjust("5 seconds");
        expect(fixture.checks()).toBe(after);
      }).pipe(Effect.scoped)
    );
  }
}

for (const scenario of ["withdraw", "late", "error"] as const) {
  it.effect(`does not complete on ${scenario}, and stops probing`, () =>
    Effect.gen(function* incompleteDrill() {
      const fixture = drillFixture("pod", scenario);
      const fiber = yield* Effect.forkScoped(fixture.program.pipe(Effect.flip));
      yield* TestClock.adjust("15 seconds");
      const error = yield* Fiber.join(fiber);
      const events = fixture.records.map(({ event }) => event);
      expect(events).not.toContain("complete");
      if (scenario === "error") {
        expect(error._tag).toBe("Forbidden");
        expect(events).not.toContain("timeout");
      } else {
        expect(error.message).toContain("timed out");
        expect(events).toContain("http_sustained_success");
        expect(events.at(-1)).toBe("timeout");
      }
      const after = fixture.checks();
      yield* TestClock.adjust("5 seconds");
      expect(fixture.checks()).toBe(after);
    }).pipe(Effect.scoped)
  );
}

it("attributes endpoints only to ready non-terminating pod UIDs", () => {
  expect(
    endpoints(
      [service("old"), service("new", false), service("new", true, true)],
      "new"
    )
  ).toEqual(new Set());
  expect(endpoints([service("new"), service("new")], "new")).toEqual(
    new Set(["canary"])
  );
});

it.effect(
  "serializes repeated and one-shot timeline writes and records millisecond UTC timestamps",
  () =>
    Effect.gen(function* timelineOutput() {
      const output = recorder();
      let active = 0;
      const timeline = yield* Timeline((event) =>
        Effect.gen(function* recordOutput() {
          active += 1;
          expect(active).toBe(1);
          yield* Effect.yieldNow;
          yield* output.write(event);
          active -= 1;
        })
      );
      yield* TestClock.adjust("1234 millis");
      yield* Effect.all(
        [
          timeline.write("http_probe", { ok: true }),
          timeline.record("endpoint_ready"),
          timeline.record("endpoint_ready"),
          timeline.write("http_probe", { ok: false }),
        ],
        { concurrency: "unbounded" }
      );
      expect(output.records).toHaveLength(3);
      expect(
        output.records
          .filter(({ event }) => event === "http_probe")
          .map(({ ok }) => ok)
      ).toEqual([true, false]);
      expect(
        output.records.filter(({ event }) => event === "endpoint_ready")
      ).toEqual([
        {
          event: "endpoint_ready",
          observedAt: "1970-01-01T00:00:01.234Z",
          elapsedSeconds: 1.234,
        },
      ]);
    })
);

it.effect(
  "requires three consecutive successes after the endpoint was seen",
  () =>
    Effect.gen(function* consecutiveSamples() {
      const output = recorder();
      const timeline = yield* Timeline(output.write);
      const recovery = yield* recoveryState;
      const samples = [true, true, false, true, true, true];
      let count = 0;
      yield* Effect.forkScoped(
        probe("http://localhost", timeline, recovery).pipe(
          Effect.provideService(HttpProbe, {
            check: () =>
              Effect.gen(function* check() {
                count += 1;
                if (count === 1) {
                  yield* Ref.update(recovery, (state) => ({
                    ...state,
                    endpointSeen: true,
                  }));
                }
                return samples[count - 1] ?? false;
              }),
          })
        )
      );
      yield* TestClock.adjust("4 seconds");
      expect((yield* Ref.get(recovery)).recovered).toBe(false);
      yield* TestClock.adjust("1 second");
      expect((yield* Ref.get(recovery)).recovered).toBe(true);
      expect(
        output.records
          .filter(({ event }) => event === "http_probe")
          .map(({ ok }) => ok)
      ).toEqual(samples);
      expect(output.records.at(-1)).toMatchObject({
        event: "http_sustained_success",
        firstSuccessAt: "1970-01-01T00:00:03.000Z",
        consecutiveSamples: 3,
      });
    }).pipe(Effect.scoped)
);
