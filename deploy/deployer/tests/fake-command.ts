import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";

import type { KubeObject } from "@homelab/apps-iac/deployer";
import { Effect, Layer } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import type { DeployerReconciler } from "../src/deploy.ts";

class FixtureExitError extends Error {
  readonly code: number;

  constructor(code: number, message: string) {
    super(message);
    this.name = "FixtureExitError";
    this.code = code;
  }
}

const normalize = (text: string) =>
  text.replaceAll(/\b20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z\b/gu, "<time>");

const sha = "3".repeat(40);
const old = "1".repeat(40);
const commits = ["5".repeat(40), "4".repeat(40), sha, "2".repeat(40), old];
const workWindow = "deployer.homelab/work-t3code-maintenance-window";
const workConsumed = "deployer.homelab/work-t3code-maintenance-consumed";
const workApproval = (scenario: string) => {
  const window = JSON.stringify({
    ...(scenario.endsWith("-break-glass")
      ? { breakGlass: true, reason: "fixture" }
      : {}),
    expiresAt: scenario.endsWith("-expired")
      ? "2026-01-01T08:30:00Z"
      : "2026-01-01T09:30:00Z",
    id: "fixture-approval",
    startsAt: scenario.endsWith("-expired")
      ? "2026-01-01T08:00:00Z"
      : "2026-01-01T08:30:00Z",
  });
  return {
    ...(scenario.endsWith("-approved") ||
    scenario.endsWith("-break-glass") ||
    scenario.endsWith("-expired") ||
    scenario.endsWith("-consumed") ||
    scenario.endsWith("-conflict") ||
    scenario.endsWith("-startup")
      ? { [workWindow]: window }
      : {}),
    ...(scenario.endsWith("-consumed")
      ? { [workConsumed]: '["fixture-approval","another-approval"]' }
      : {}),
  };
};

const e2eRuns = (scenario: string) => {
  if (scenario === "e2e-invalid") {
    return { workflow_runs: null };
  }
  if (scenario === "e2e-missing") {
    return { workflow_runs: [] };
  }
  const dispatchConclusion =
    scenario === "e2e-newest-failed" ? "failure" : "success";
  let headConclusion = null;
  if (scenario === "e2e-head-green") {
    headConclusion = "success";
  } else if (scenario === "e2e-head-cancelled") {
    headConclusion = "cancelled";
  }
  return {
    workflow_runs: [
      {
        conclusion: "success",
        event: "pull_request",
        head_sha: commits[0],
        status: "completed",
      },
      {
        conclusion: headConclusion,
        event: "push",
        head_sha: commits[0],
        status: scenario.startsWith("e2e-head-") ? "completed" : "in_progress",
      },
      {
        conclusion: "success",
        event: "push",
        head_sha: commits[0],
        status: "completed",
      },
      {
        conclusion: "success",
        event: "push",
        head_sha: commits[1],
        status: "completed",
      },
      {
        conclusion: dispatchConclusion,
        event: "workflow_dispatch",
        head_sha: sha,
        status: "completed",
      },
      {
        conclusion: "success",
        event: "push",
        head_sha: sha,
        status: "completed",
      },
    ].filter(
      (run) => scenario !== "e2e-head-missing" || run.head_sha !== commits[0]
    ),
  };
};

const forbidden = () => new Response(null, { status: 403 });

// oxlint-disable-next-line complexity -- The fixture dispatches HTTP requests for all parity scenarios.
const fakeResponse = (
  method: string,
  url: string,
  headers: Headers,
  scenario: string,
  trace: string
): Response => {
  const accept = headers.get("accept");
  appendFileSync(
    trace,
    `${JSON.stringify({
      tool: "http",
      argv: [method, ...(accept ? [`Accept: ${accept}`] : []), url],
    })}\n`
  );
  if (url.includes("/actions/workflows/e2e.yaml/")) {
    if (scenario === "e2e-denied") {
      return forbidden();
    }
    const e2e = e2eRuns(scenario);
    if (scenario === "e2e-truncated") {
      return new Response('{"workflow_runs":[');
    }
    if (scenario === "e2e-full-page") {
      const runs = e2e.workflow_runs ?? [];
      return Response.json({
        workflow_runs: Array.from({ length: 100 }, (_, index) => ({
          ...runs[index % runs.length],
          display_title: "x".repeat(12_000),
        })),
      });
    }
    return Response.json(e2e);
  }
  if (url.startsWith("https://api.github.com/")) {
    if (scenario === "api-denied") {
      return forbidden();
    }
    const workflowRuns = [
      [commits[0], "in_progress", null],
      [commits[0], "completed", "success"],
      [commits[1], "completed", "failure"],
      [sha, "completed", "failure"],
      [sha, "completed", "success"],
      [commits[3], "completed", "cancelled"],
      [old, "completed", "success"],
    ].map(([head_sha, status, conclusion]) => ({
      head_sha,
      status:
        scenario === "ci-null-status" && status === "in_progress"
          ? null
          : status,
      conclusion: scenario === "no-green" ? "failure" : conclusion,
    }));
    return Response.json({ workflow_runs: workflowRuns });
  }
  if (url.startsWith("https://ghcr.io/token?")) {
    return Response.json(
      scenario === "invalid-token" ? {} : { token: "fixture-anonymous-pull" }
    );
  }
  if (headers.get("authorization") !== "Bearer fixture-anonymous-pull") {
    return forbidden();
  }
  if (url.includes("/tags/list")) {
    if (scenario === "registry-denied") {
      return forbidden();
    }
    if (scenario === "null-tags") {
      return Response.json({ tags: null });
    }
    if (scenario === "missing-tags") {
      return Response.json({});
    }
    if (scenario === "invalid-tags") {
      return Response.json({ tags: "sha-1111111" });
    }
    if (scenario === "invalid-link") {
      return Response.json(
        { tags: [] },
        {
          headers: { Link: '<https://example.com/registry>; rel="next"' },
        }
      );
    }
    const newer = ["sha-5555555", "sha-4444444", "sha-2222222"];
    const rebuilt = url.includes("/worker/") && url.includes("last=");
    const page =
      !url.includes("last=") &&
      url.includes("/worker/") &&
      !url.includes("/factory/");
    let tags = newer;
    if (scenario === "empty-tags") {
      tags = [];
    } else if (!page && scenario !== "no-image") {
      tags = [...newer, rebuilt ? "sha-3333333" : "sha-1111111"];
    }
    return Response.json(
      { tags },
      {
        headers: page
          ? {
              LiNk: '</v2/gwkline/homelab/worker/tags/list?last=sha-2222222>; rel="next"',
            }
          : {},
      }
    );
  }
  if (url.includes("/manifests/")) {
    if (scenario === "digest-denied") {
      return forbidden();
    }
    return new Response(null, {
      headers:
        scenario === "no-digest"
          ? {}
          : {
              "Docker-Content-Digest":
                scenario === "invalid-digest"
                  ? "sha256:broken"
                  : `sha256:${(url.endsWith("3333333") ? "3" : "1").repeat(64)}`,
            },
    });
  }
  throw new Error(`unexpected HTTP request: ${method} ${url}`);
};

export const fixtureHttp = (scenario: string, trace: string) =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request, url) =>
      Effect.sync(() =>
        HttpClientResponse.fromWeb(
          request,
          fakeResponse(
            request.method,
            url.href,
            new Headers(request.headers),
            scenario,
            trace
          )
        )
      )
    )
  );

export const withFixtureHttp = (scenario: string, trace: string) =>
  Effect.provide(fixtureHttp(scenario, trace));

const recordReconciliation = (
  trace: string,
  stage: string,
  manifests: readonly KubeObject[]
) =>
  appendFileSync(
    trace,
    `${JSON.stringify({ tool: "alchemy", argv: ["reconcile", stage], input: manifests })}\n`
  );

export const withFixtureReconciler = (
  reconciler: typeof DeployerReconciler,
  scenario: string,
  trace: string
) =>
  Effect.provideService(
    reconciler,
    (
      manifests: readonly KubeObject[],
      _work: string,
      stage: string,
      onlyLegacy: boolean
    ) =>
      Effect.gen(function* reconcileFixture() {
        if (onlyLegacy) {
          return;
        }
        const { err, ExitCode, out } = yield* Effect.promise(
          () => import("../src/shared.ts")
        );
        yield* Effect.sync(() => recordReconciliation(trace, stage, manifests));
        if (scenario === "apply-denied") {
          yield* err("fixture: apply forbidden\n");
          return yield* Effect.fail(new ExitCode(13));
        }
        yield* out("fixture: applied\n");
      })
  );

interface FixtureCondition {
  readonly message?: string;
  readonly reason?: string;
  readonly status: string;
  readonly type: string;
}

interface FixturePod {
  readonly metadata: {
    readonly deletionTimestamp?: string;
    readonly name: string;
    readonly namespace: string;
  };
  readonly status: {
    readonly conditions?: readonly FixtureCondition[];
    readonly phase?: string;
  };
}

const pendingPod = (message: string): FixturePod => ({
  metadata: { name: "app-1", namespace: "agents" },
  status: {
    conditions: [
      {
        message,
        reason: "Unschedulable",
        status: "False",
        type: "PodScheduled",
      },
    ],
    phase: "Pending",
  },
});

// Pods matching a ProgressDeadlineExceeded deployment's selector: only the
// dead-node volume affinity and NotReady-node messages may be skipped; the
// crash-looping (scheduled) and CPU-starved pods must keep the full wait.
const terminatingPod = (reason: string, deletionTimestamp: string) => ({
  metadata: { deletionTimestamp, name: "app-0", namespace: "agents" },
  status: {
    conditions: [
      { reason, status: "True", type: "DisruptionTarget" },
      { status: "False", type: "Ready" },
    ],
    phase: "Running",
  },
});

const stalledPods: Record<string, readonly FixturePod[]> = {
  "stalled-stateful-pinned-absent": [
    pendingPod(
      "0/2 nodes are available: 2 node(s) didn't match Pod's node affinity/selector. preemption: 0/2 nodes are available: 2 Preemption is not helpful for scheduling."
    ),
  ],
  "stalled-stateful-pinned-busy": [
    pendingPod(
      "0/2 nodes are available: 1 Insufficient cpu, 1 node(s) didn't match Pod's node affinity/selector."
    ),
  ],
  "stalled-stateful-evicting": [
    terminatingPod("DeletionByTaintManager", "2999-01-01T00:00:00Z"),
  ],
  "stalled-stateful-preempted": [
    terminatingPod("PreemptionByScheduler", "2020-01-01T00:00:00Z"),
  ],
  "stalled-stateful-terminating": [
    terminatingPod("DeletionByTaintManager", "2020-01-01T00:00:00Z"),
  ],
  "stalled-crashloop": [
    {
      metadata: { name: "app-1", namespace: "agents" },
      status: {
        conditions: [
          {
            message: "back-off 5m0s restarting failed container=app",
            reason: "CrashLoopBackOff",
            status: "False",
            type: "Ready",
          },
          { status: "True", type: "PodScheduled" },
        ],
        phase: "Running",
      },
    },
  ],
  "stalled-insufficient": [
    pendingPod("0/3 nodes are available: 3 Insufficient cpu."),
  ],
  "stalled-node-notready": [
    pendingPod("0/3 nodes are available: 3 node(s) were not ready."),
  ],
  "stalled-volume-affinity": [
    pendingPod(
      "0/6 nodes are available: 1 node(s) had volume node affinity conflict, 5 node(s) didn't match Pod's node affinity/selector."
    ),
  ],
};

// oxlint-disable-next-line complexity -- The fixture dispatches tool calls for all parity scenarios.
export const fakeCommand = (
  tool: string,
  args: readonly string[],
  scenario: string,
  trace: string,
  stdin: () => string
) => {
  let output = "";
  let stderr = "";
  let exitCode = 0;
  const result = () => ({ exitCode, stderr, stdout: output });
  const stdout = (value: string) => {
    output += value;
  };
  const json = (value: unknown) => stdout(`${JSON.stringify(value)}\n`);
  const stop = (code: number, message = ""): never => {
    throw new FixtureExitError(code, message);
  };
  const flag = (name: string) => args[args.indexOf(name) + 1] ?? "";
  const record = (argv: readonly string[], input?: string) =>
    appendFileSync(
      trace,
      `${JSON.stringify({
        tool,
        argv: argv.map(normalize),
        ...(input === undefined ? {} : { input: normalize(input) }),
      })}\n`
    );
  const image = "ghcr.io/gwkline/homelab/";
  const id = "aaaa0000-1111-2222-3333-444444444444";
  const workDeploy = scenario.startsWith("work-deploy-");
  const workRollback = scenario.startsWith("work-rollback-");
  const stateful = workRollback || scenario.startsWith("stateful");
  const kind = stateful ? "StatefulSet" : "Deployment";
  const revision = "deployer.homelab/revision";
  const history = "deployer.homelab/history";
  const intent = "deployer.homelab/intent";
  const rollbackId = "deployer.homelab/rollback-id";
  const shape = {
    apiVersion: "apps/v1",
    kind,
    metadata: workRollback
      ? { namespace: "work", name: "work-t3code" }
      : { namespace: "agents", name: "app" },
    spec: { replicas: 3 },
  };
  const template = (name: string) => ({
    metadata: {},
    spec: { containers: [{ name: "app", image: image + name }] },
  });
  const previous = {
    revision: old,
    at: "old-time",
    template: template("previous"),
  };
  const live = {
    ...shape,
    metadata: {
      ...shape.metadata,
      uid: "app-uid",
      generation: 11,
      resourceVersion: "99",
      annotations: {
        [revision]: scenario === "e2e-head-green" ? commits[0] : sha,
        [intent]: JSON.stringify(shape),
        [history]: JSON.stringify({
          good: { revision: sha, at: "now", template: template("current") },
          previous,
        }),
      },
    },
    spec: {
      ...shape.spec,
      template: template("current"),
      progressDeadlineSeconds: 600,
    },
  };
  const restored = {
    ...live,
    metadata: {
      ...live.metadata,
      generation: 12,
      annotations: {
        ...live.metadata.annotations,
        [revision]: old,
        [rollbackId]: id,
      },
    },
    spec: { ...live.spec, template: previous.template },
    status: { observedGeneration: 12, updateRevision: "restored" },
  };
  const workContainer = {
    name: "app",
    image: `${image}worker@sha256:${"3".repeat(64)}`,
    imagePullPolicy: "IfNotPresent",
  };
  const work = {
    ...live,
    kind: "StatefulSet",
    metadata: { ...live.metadata, name: "work-t3code", namespace: "work" },
    spec: {
      replicas: 1,
      template: { metadata: {}, spec: { containers: [workContainer] } },
    },
  };
  const workBefore = {
    ...work,
    spec: {
      ...work.spec,
      template: {
        metadata: {
          annotations: { "kubectl.kubernetes.io/restartedAt": "restart" },
        },
        spec: {
          containers: [
            {
              ...workContainer,
              ...(scenario.endsWith("-unchanged") ||
              scenario.endsWith("-security")
                ? {}
                : { image: `${image}worker@sha256:${"1".repeat(64)}` }),
              ...(scenario.endsWith("-security")
                ? {
                    securityContext: { readOnlyRootFilesystem: true },
                    volumeMounts: [{ name: "tmp", mountPath: "/tmp" }],
                  }
                : {}),
            },
          ],
        },
      },
    },
  };
  const queueFixture = {
    data: {
      outcome: "{}",
      request: JSON.stringify({
        app: { ...shape.metadata, kind, uid: "app-uid" },
        id,
        previous,
      }),
    },
    metadata: { annotations: workApproval(scenario), resourceVersion: "12" },
  };
  const count = (fragment: string) =>
    existsSync(trace)
      ? readFileSync(trace, "utf-8")
          .split("\n")
          .filter((line) => line.includes(fragment)).length
      : 0;

  try {
    if (tool === "git") {
      record(args, args.includes("--stdin") ? stdin() : undefined);
      switch (args[0]) {
        case "clone": {
          mkdirSync(args.at(-1) ?? "", { recursive: true });
          break;
        }
        case "ls-remote": {
          stdout(`${commits[0]}\trefs/heads/main\n`);
          break;
        }
        case "rev-list": {
          stdout(`${commits.join("\n")}\n`);
          break;
        }
        case "sparse-checkout":
        case "-c": {
          break;
        }
        default: {
          stop(99, "unexpected git call\n");
        }
      }
    } else if (tool === "kubectl") {
      const ns = args[0] === "-n" ? args[1] : undefined;
      const [verb, resource] = ns ? args.slice(2) : args;
      let input: string | undefined;
      if (args.includes("-f")) {
        const file = flag("-f");
        input = file === "-" ? stdin() : readFileSync(file, "utf-8");
      }
      const foundApply = count('"apply"');
      const foundDelete = count('"delete"');
      const foundGet = count('"get","deployment/app"');
      const foundPatch = count('"patch","deployment/app"');
      record(args, input);
      switch (verb) {
        case "kustomize": {
          if (resource === "deploy/factory/base") {
            stdout(
              `apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: factory-profile-fixture\n  namespace: agents\ndata:\n  profile.json: |\n    {"image":"${image}factory/worker:latest","fixture":true}\n  nested: |\n    kind: Role\n---\napiVersion: rbac.authorization.k8s.io/v1\nkind: Role\nmetadata:\n  name: skipped\n  namespace: agents\n  annotations:\n    image: ${image}skip:latest\n`
            );
          } else if (resource === "deploy/knowledge/base") {
            if (scenario === "render-failed") {
              stop(5, "fixture: render refused\n");
            }
            stdout(
              `apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: app\n  namespace: agents\nspec:\n  template:\n    spec:\n      containers:\n      - name: app\n        image: ${image}worker:latest\n\n`
            );
          } else if (
            resource === "deploy/t3code-desktop/base" &&
            (scenario.startsWith("desktop-") || workDeploy)
          ) {
            stdout(
              `apiVersion: apps/v1\nkind: StatefulSet\nmetadata:\n  name: t3code-desktop\n  namespace: agents\nspec:\n  template:\n    spec:\n      containers:\n      - name: app\n        image: ${image}worker:latest\n`
            );
          } else if (resource === "deploy/work-t3code/base" && workDeploy) {
            stdout(
              `apiVersion: apps/v1\nkind: StatefulSet\nmetadata:\n  name: work-t3code\n  namespace: work\nspec:\n  template:\n    spec:\n      containers:\n      - name: app\n        image: ${image}worker:latest\n`
            );
          }
          break;
        }
        case "diff": {
          if (scenario === "diff-denied") {
            stop(2, "fixture: admission refused\n");
          }
          if (
            scenario === "desktop-diff-denied" &&
            input?.includes('"name": "t3code-desktop"')
          ) {
            stop(2, "fixture: desktop admission refused\n");
          }
          const code = scenario === "no-changes" ? 0 : 1;
          if (code === 1) {
            stdout("fixture: changes\n");
          }
          exitCode = code;
          break;
        }
        case "apply": {
          if (
            workDeploy &&
            ns === "work" &&
            args.includes("--dry-run=server")
          ) {
            json(work);
          } else if (!ns) {
            stop(99, "unexpected kubectl apply in deployer\n");
          } else if (
            args.includes("--dry-run=server") &&
            scenario === "rollback-denied"
          ) {
            stop(1, "fixture: rollback admission refused\n");
          } else if (
            args.includes("--dry-run=server") &&
            scenario === "rollback-extra-settings"
          ) {
            json({
              ...restored,
              spec: {
                ...restored.spec,
                template: {
                  ...previous.template,
                  spec: { ...previous.template.spec, hostNetwork: true },
                },
              },
            });
          } else {
            json(restored);
          }
          break;
        }
        case "get": {
          if (resource === "--ignore-not-found") {
            break;
          }
          if (resource === "configmap" && scenario.startsWith("pass-")) {
            json({
              data: { outcome: "{}" },
              metadata: {
                annotations: {
                  "deployer.homelab/pass": JSON.stringify({
                    checked: "2026-01-01T12:00:00Z",
                    head: commits[0],
                    rollback: "{}",
                    seen: "2026-01-01T11:00:00Z",
                    status: scenario === "pass-failed" ? "failed" : "done",
                  }),
                },
              },
            });
          } else if (resource === "configmap" && (workDeploy || workRollback)) {
            json(queueFixture);
          } else if (resource === "configmap") {
            const app = {
              namespace: "agents",
              name: scenario === "rollback-ineligible" ? "console" : "app",
              kind,
              uid: "app-uid",
            };
            const request = {
              id,
              app,
              previous: {
                ...previous,
                at: scenario === "stale-anchor" ? "stale" : previous.at,
              },
            };
            json({
              metadata: { resourceVersion: "12" },
              data: {
                request:
                  scenario === "no-request" ? "null" : JSON.stringify(request),
                outcome:
                  scenario === "already-finished"
                    ? JSON.stringify({ id })
                    : "{}",
              },
            });
          } else if (resource === "cronjob") {
            if (scenario === "pause-denied") {
              stop(1, "fixture: cannot read schedule\n");
            }
            json({
              spec: { suspend: scenario !== "unpaused" },
              status: { active: [] },
            });
          } else if (resource === "pods") {
            json({
              items: scenario.startsWith("stalled-")
                ? (stalledPods[scenario] ?? [])
                : [
                    {
                      metadata: {
                        name: "app-0",
                        uid: "pod-uid",
                        resourceVersion: "9",
                        labels: { "controller-revision-hash": "bad" },
                        ownerReferences: [
                          {
                            controller: true,
                            kind: "StatefulSet",
                            uid: "app-uid",
                          },
                        ],
                      },
                    },
                  ],
            });
          } else if (scenario === "stale-generation" && foundGet > 0) {
            json({ ...live, metadata: { ...live.metadata, generation: 50 } });
          } else if (scenario === "stale-revision" && foundGet > 0) {
            json({
              ...live,
              metadata: {
                ...live.metadata,
                annotations: {
                  ...live.metadata.annotations,
                  [revision]: "other",
                },
              },
            });
          } else if (
            scenario === "rollback-replaced" ||
            (scenario === "stale-uid" && foundGet > 0)
          ) {
            json({
              ...live,
              metadata: { ...live.metadata, uid: "replacement" },
            });
          } else if (scenario.startsWith("stalled-")) {
            json({
              ...live,
              kind: scenario.startsWith("stalled-stateful-")
                ? "StatefulSet"
                : live.kind,
              spec: {
                ...live.spec,
                selector: { matchLabels: { app: "app" } },
                template: {
                  ...live.spec.template,
                  spec: {
                    ...live.spec.template.spec,
                    nodeSelector: {
                      "kubernetes.io/hostname": "gkline-desktop",
                    },
                  },
                },
              },
              status: {
                conditions: [
                  { status: "False", type: "Available" },
                  {
                    message: 'ReplicaSet "app-1" has timed out progressing.',
                    reason: "ProgressDeadlineExceeded",
                    status: "False",
                    type: "Progressing",
                  },
                ],
              },
            });
          } else if (workDeploy && resource === "statefulset/work-t3code") {
            if (scenario.endsWith("-unreadable")) {
              stdout("{");
            } else {
              json(count('"reconcile","workT3code"') > 0 ? work : workBefore);
            }
          } else if (scenario.startsWith("desktop-") || workDeploy) {
            json(
              resource === "statefulset/t3code-desktop"
                ? {
                    ...live,
                    kind: "StatefulSet",
                    metadata: { ...live.metadata, name: "t3code-desktop" },
                  }
                : live
            );
          } else {
            json(
              foundApply > 1 ||
                scenario === "already-applied" ||
                scenario === "work-rollback-resumed"
                ? restored
                : live
            );
          }
          break;
        }
        case "wait": {
          stdout("fixture: observed\n");
          break;
        }
        case "delete": {
          if (foundDelete === 0 || scenario === "stateful-conflict-exhausted") {
            stop(1, "Error from server (Conflict): fixture\n");
          }
          stop(1, "Error from server (NotFound): fixture\n");
          break;
        }
        case "rollout": {
          if (
            scenario === "rollout-failed" ||
            scenario.startsWith("stalled-") ||
            (scenario.endsWith("-startup") &&
              resource === "status" &&
              args.includes("statefulset/work-t3code"))
          ) {
            stop(1, "fixture: rollout failed\n");
          }
          stdout("fixture: rolled out\n");
          break;
        }
        case "patch": {
          if (resource === "configmap" && args.includes("agents")) {
            if (flag("-p").includes(workConsumed)) {
              if (scenario.endsWith("-conflict")) {
                stop(1, "fixture: conflicting claim\n");
              }
              json({
                ...queueFixture,
                metadata: { ...queueFixture.metadata, resourceVersion: "13" },
              });
            } else {
              stdout("fixture: patched configmap\n");
            }
            break;
          }
          if (scenario === "patch-denied") {
            stop(1, "Error from server (Forbidden): fixture\n");
          }
          if (
            scenario === "patch-exhausted" ||
            (["patch-retry", "stale-uid", "stale-revision"].includes(
              scenario
            ) &&
              foundPatch === 0)
          ) {
            stop(1, "Error from server (Conflict): fixture\n");
          }
          stdout(`fixture: patched ${resource}\n`);
          break;
        }
        default: {
          stop(99, "unexpected kubectl command\n");
        }
      }
    } else {
      record(args);
      stop(99, `unexpected command ${tool}\n`);
    }
  } catch (error) {
    if (!(error instanceof FixtureExitError)) {
      throw error;
    }
    exitCode = error.code;
    stderr = error.message;
  }
  return result();
};

if (import.meta.main) {
  const [tool, ...args] = process.argv.slice(2);
  const { FIXTURE_CASE: scenario, FIXTURE_TRACE: trace } = process.env;
  if (tool === undefined || !scenario || !trace) {
    throw new Error("fixture environment is required");
  }
  const result = fakeCommand(tool, args, scenario, trace, () =>
    readFileSync(0, "utf-8")
  );
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  process.exitCode = result.exitCode;
}
