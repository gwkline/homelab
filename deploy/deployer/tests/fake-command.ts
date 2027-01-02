// Keep this shim Node-only (no Effect imports) so fake-command subprocesses start quickly in CI.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";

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

export const sha = "3".repeat(40);
export const old = "1".repeat(40);
export const commits = [
  "5".repeat(40),
  "4".repeat(40),
  sha,
  "2".repeat(40),
  old,
] as const;
const workWindow = "deployer.homelab/work-t3code-maintenance-window";
const workConsumed = "deployer.homelab/work-t3code-maintenance-consumed";
const hermesHold = "deployer.homelab/hermes-legacy-hold";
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

export type HermesLiveMutation = (live: {
  apiVersion: string;
  kind: string;
  metadata: Record<string, unknown>;
}) => unknown;

// oxlint-disable-next-line complexity -- The fixture dispatches tool calls for all parity scenarios.
export const fakeCommand = (
  tool: string,
  args: readonly string[],
  scenario: string,
  trace: string,
  stdin: () => string,
  previousPass?: string,
  mutateHermesLive?: HermesLiveMutation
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
  const hermesDeploy = scenario.startsWith("hermes-deploy-");
  // The queued request and the returned object name different workloads.
  const swapped = scenario.startsWith("swapped-rollback-");
  const hermesRollback = swapped || scenario.startsWith("hermes-rollback-");
  const hermesScaledDown = scenario.includes("-zero");
  const hermesQueueMissing = scenario.startsWith("hermes-deploy-queue-missing");
  let hold: string | undefined;
  if (scenario.endsWith("-held")) {
    hold = JSON.stringify({ id: "fixture-hold", reason: "fixture cutover" });
  } else if (scenario.endsWith("-malformed")) {
    hold = "{";
  }
  const stateful =
    workRollback || hermesRollback || scenario.startsWith("stateful");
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
      : { namespace: "agents", name: hermesRollback ? "hermes" : "app" },
    spec: { replicas: hermesRollback && hermesScaledDown ? 0 : 3 },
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
        ...(!hermesDeploy && hold !== undefined ? { [hermesHold]: hold } : {}),
        [revision]: [
          "e2e-head-green",
          "release-success",
          "release-not-needed",
          "release-map-revert",
          "release-map-failed-refresh",
          "release-inherited-rerun-failed",
          "release-rerun-failed",
          "release-rerun-pending",
          "release-rerun-cancelled",
          "release-rerun-success",
          "release-rerun-tied",
          "release-rerun-tied-reversed",
        ].includes(scenario)
          ? commits[0]
          : sha,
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
  // A response that names another object than the one the worker asked for.
  const unverified = (stage: string) => {
    const [, field] = scenario.split(`unverified-${stage}-`);
    return field?.replace(/-approved$/u, "");
  };
  // A field is a name ("kind") or a shape such as "idmacn": one letter each for
  // apiVersion, kind, namespace and name, saying whether the answer matches the
  // request (m), leaves the field out (a), contradicts it (c), sets it to null
  // (n) or, for kind, lowercases it (k). A trailing "b" also makes the
  // annotations unreadable.
  const misnamed = <
    T extends { apiVersion: string; kind: string; metadata: object },
  >(
    value: T,
    field: string | undefined
  ) => {
    const shaped = /^id(?<states>[mackn]{4})(?<unreadable>b?)$/u.exec(
      field ?? ""
    )?.groups;
    const state = (index: number, name: string) => {
      if (shaped) {
        return shaped.states?.[index - 1];
      }
      return field === name ? "c" : "m";
    };
    const namespace =
      "namespace" in value.metadata && value.metadata.namespace === "work"
        ? "agents"
        : "work";
    const pick = (index: number, name: string, other: object) => {
      const kept = state(index, name);
      if (kept === "m") {
        return {};
      }
      if (kept === "k") {
        return { kind: value.kind.toLowerCase() };
      }
      if (kept === "n") {
        return { [name]: null };
      }
      return kept === "c" ? other : { [name]: undefined };
    };
    return {
      ...value,
      ...pick(1, "apiVersion", { apiVersion: "apps/v9" }),
      ...pick(2, "kind", {
        kind: value.kind === "Deployment" ? "StatefulSet" : "Deployment",
      }),
      metadata: {
        ...value.metadata,
        ...(shaped?.unreadable ? { annotations: { unreadable: 7 } } : {}),
        ...pick(4, "name", { name: "fixture-other" }),
        ...pick(3, "namespace", { namespace }),
        ...(field === "uid" ? { uid: "replacement" } : {}),
      },
    };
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
    apiVersion: "v1",
    kind: "ConfigMap",
    data: {
      outcome: "{}",
      request: JSON.stringify({
        app: { ...shape.metadata, kind, uid: "app-uid" },
        id,
        previous,
      }),
    },
    metadata: {
      annotations: workApproval(scenario),
      name: "deployer-rollback",
      namespace: "agents",
      resourceVersion: "12",
    },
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
        case "log": {
          if (args.at(-1) === "scripts/ci/release-digests.ts") {
            if (scenario.startsWith("release-map-")) {
              stdout(`${commits[3]}\n`);
            }
            break;
          }
          if (scenario.startsWith("release-")) {
            const cutover =
              scenario === "release-inherited-rerun-failed" ? 3 : 1;
            stdout(`${commits[cutover]}\n`);
          }
          break;
        }
        case "merge-base": {
          exitCode = scenario === "e2e-head-cancelled" ? 1 : 0;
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
          } else if (
            scenario.startsWith("stalled-stateful-")
              ? resource === "deploy/t3code/base"
              : resource === "deploy/knowledge/base"
          ) {
            if (scenario === "render-failed") {
              stop(5, "fixture: render refused\n");
            }
            const rendered = scenario.startsWith("stalled-stateful-")
              ? "StatefulSet"
              : "Deployment";
            stdout(
              `apiVersion: apps/v1\nkind: ${rendered}\nmetadata:\n  name: app\n  namespace: agents\nspec:\n  template:\n    spec:\n      containers:\n      - name: app\n        image: ${image}worker:latest\n\n`
            );
          } else if (resource === "deploy/hermes/base" && hermesDeploy) {
            stdout(
              `apiVersion: apps/v1\nkind: StatefulSet\nmetadata:\n  name: hermes\n  namespace: agents\nspec:\n  replicas: 1\n  template:\n    spec:\n      containers:\n      - name: app\n        image: ${image}worker:latest\n`
            );
          } else if (
            resource === "deploy/t3code-desktop/base" &&
            (scenario.startsWith("desktop-") || workDeploy)
          ) {
            stdout(
              `apiVersion: apps/v1\nkind: StatefulSet\nmetadata:\n  name: t3code-desktop\n  namespace: agents\nspec:\n  template:\n    spec:\n      containers:\n      - name: app\n        image: ${image}worker:latest\n`
            );
          } else if (
            resource === "deploy/namespaces/base" ||
            resource === "deploy/deployer/base" ||
            resource === "deploy/personal-knowledge/base"
          ) {
            stdout(
              "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: skipped\n  namespace: agents\n"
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
            json(misnamed(work, unverified("projected")));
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
          } else if (
            args.includes("--dry-run=server") &&
            scenario.startsWith("swapped-rollback-dry-run")
          ) {
            json({
              ...restored,
              metadata: { ...restored.metadata, name: "fixture-other" },
            });
          } else if (args.includes("--dry-run=server")) {
            json(misnamed(restored, unverified("dry-run")));
          } else {
            json(misnamed(restored, unverified("write")));
          }
          break;
        }
        case "get": {
          if (
            [
              "deployments,statefulsets",
              "deployments",
              "statefulsets",
            ].includes(resource ?? "")
          ) {
            stdout(
              JSON.stringify({
                items:
                  ns === "agents" && scenario === "e2e-head-cancelled"
                    ? [
                        {
                          metadata: {
                            annotations: {
                              "deployer.homelab/revision": commits[0],
                            },
                          },
                        },
                      ]
                    : [],
              })
            );
            break;
          }
          if (resource === "--ignore-not-found") {
            if (ns === "agents" && args.includes("statefulset/hermes")) {
              if (scenario === "hermes-deploy-read-error") {
                stop(1, "fixture: StatefulSet read failed\n");
              }
              if (scenario === "hermes-deploy-invalid-live") {
                stdout("{");
              } else if (scenario === "hermes-deploy-incomplete-live") {
                json({ metadata: {} });
              } else if (
                hold !== undefined ||
                hermesScaledDown ||
                scenario.endsWith("-running")
              ) {
                const liveHold =
                  scenario === "hermes-deploy-hold-during-diff-running" &&
                  count('"diff"') > 0
                    ? '{"id":"late-hold","reason":"fixture cutover"}'
                    : hold;
                const hermesLive = {
                  ...live,
                  kind: "StatefulSet",
                  metadata: {
                    ...live.metadata,
                    annotations: {
                      ...live.metadata.annotations,
                      ...(liveHold === undefined
                        ? {}
                        : { [hermesHold]: liveHold }),
                    },
                    name: "hermes",
                  },
                  spec: { ...live.spec, replicas: hermesScaledDown ? 0 : 1 },
                };
                json(
                  mutateHermesLive ? mutateHermesLive(hermesLive) : hermesLive
                );
              }
            } else if (unverified("live")) {
              json(misnamed(live, unverified("live")));
            } else if (
              unverified("desktop") &&
              args.includes("statefulset/t3code-desktop")
            ) {
              json(
                misnamed(
                  {
                    ...live,
                    kind: "StatefulSet",
                    metadata: { ...live.metadata, name: "t3code-desktop" },
                  },
                  unverified("desktop")
                )
              );
            }
            break;
          }
          if (resource === "configmap" && previousPass !== undefined) {
            json({
              apiVersion: "v1",
              kind: "ConfigMap",
              data: { outcome: "{}" },
              metadata: {
                name: "deployer-rollback",
                namespace: "agents",
                annotations: { "deployer.homelab/pass": previousPass },
              },
            });
          } else if (resource === "configmap" && scenario.startsWith("pass-")) {
            json({
              apiVersion: "v1",
              kind: "ConfigMap",
              data: { outcome: "{}" },
              metadata: {
                name: "deployer-rollback",
                namespace: "agents",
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
            // "approval" answers wrongly only after the pass-record read.
            json(
              misnamed(
                queueFixture,
                unverified("queue") ??
                  (count('"get","configmap"') > 1
                    ? unverified("approval")
                    : undefined)
              )
            );
          } else if (resource === "configmap" && unverified("queue")) {
            json(misnamed(queueFixture, unverified("queue")));
          } else if (resource === "configmap") {
            if (scenario === "hermes-deploy-queue-denied-held") {
              stop(
                1,
                'Error from server (Forbidden): configmaps "deployer-rollback" is forbidden\n'
              );
            }
            if (scenario === "hermes-deploy-queue-timeout-held") {
              stop(1, "error: context deadline exceeded\n");
            }
            if (scenario === "hermes-deploy-queue-invalid-json-held") {
              stdout("{");
              break;
            }
            if (hermesQueueMissing) {
              stop(
                1,
                'Error from server (NotFound): configmaps "deployer-rollback" not found\n'
              );
            }
            const app = {
              namespace: "agents",
              name:
                scenario === "rollback-ineligible"
                  ? "console"
                  : shape.metadata.name,
              kind,
              uid: "app-uid",
              ...(scenario.startsWith("swapped-rollback-name")
                ? { name: "fixture-other" }
                : {}),
              ...(scenario.startsWith("swapped-rollback-namespace")
                ? { namespace: "work" }
                : {}),
              ...(scenario.startsWith("swapped-rollback-kind")
                ? { kind: "Deployment" }
                : {}),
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
              apiVersion: "v1",
              kind: "ConfigMap",
              metadata: {
                name: "deployer-rollback",
                namespace: "agents",
                resourceVersion: "12",
              },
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
            json(
              misnamed(
                {
                  apiVersion: "batch/v1",
                  kind: "CronJob",
                  metadata: { name: "deployer", namespace: "agents" },
                  spec: { suspend: scenario !== "unpaused" },
                  status: { active: [] },
                },
                unverified("schedule")
              )
            );
          } else if (resource === "pods") {
            json({
              items: scenario.startsWith("stalled-")
                ? (stalledPods[scenario] ?? [])
                : [
                    misnamed(
                      {
                        apiVersion: "v1",
                        kind: "Pod",
                        metadata: {
                          name:
                            unverified("pods") === "name"
                              ? "../../work/pods/app-0"
                              : "app-0",
                          namespace: shape.metadata.namespace,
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
                      unverified("pods") === "name"
                        ? undefined
                        : unverified("pods")
                    ),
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
              json(
                misnamed(
                  count('"reconcile","workT3code"') > 0 ? work : workBefore,
                  unverified("work")
                )
              );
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
          } else if (hermesRollback && scenario.endsWith("-invalid-live")) {
            stdout("{");
          } else if (hermesRollback && mutateHermesLive && foundApply === 0) {
            json(mutateHermesLive(live));
          } else if (unverified("read") && foundApply > 1) {
            json(misnamed(restored, unverified("read")));
          } else if (unverified("confirm") && count('"rollout"') > 0) {
            json(misnamed(restored, unverified("confirm")));
          } else if (hermesDeploy && resource === "statefulset/hermes") {
            json({
              ...live,
              kind: "StatefulSet",
              metadata: { ...live.metadata, name: "hermes" },
            });
          } else {
            json(
              misnamed(
                foundApply > 1 ||
                  scenario === "already-applied" ||
                  scenario === "work-rollback-resumed"
                  ? restored
                  : live,
                // "resync" answers wrongly only once the rollout wait has run.
                unverified("sync") ??
                  (count('"rollout"') > 0 ? unverified("resync") : undefined)
              )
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
            if (hermesQueueMissing) {
              stop(
                1,
                'Error from server (NotFound): configmaps "deployer-rollback" not found\n'
              );
            }
            if (flag("-p").includes(workConsumed)) {
              if (scenario.endsWith("-conflict")) {
                stop(1, "fixture: conflicting claim\n");
              }
              const claimed = misnamed(queueFixture, unverified("claim"));
              json({
                ...claimed,
                metadata: { ...claimed.metadata, resourceVersion: "13" },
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
