import path from "node:path";

import {
  deployerImageRepos,
  deployerTargets,
  ImageDigests,
  pinDeployerImages,
  reconcileManifests,
  renderDeployerBatches,
  resolveDeployerKubeconfig,
} from "@homelab/apps-iac/deployer";
import type { KubeObject } from "@homelab/apps-iac/deployer";
import { Context, DateTime, Effect, Schema } from "effect";
import { FileSystem } from "effect/FileSystem";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";

import {
  hermesNamespace,
  hermesStatefulSet,
  isLegacyHermes,
  parseHermesHold,
  readHermesHoldAnnotation,
} from "./hermes-hold.ts";
import {
  check,
  command,
  deployerObjects,
  err,
  ExitCode,
  fail,
  goodRolloutPatch,
  isAnotherObject,
  isRequestedObject,
  keepRevision,
  out,
  report,
  revisionOf,
  runMain,
  settled,
  spawn,
  stripNewlines,
} from "./shared.ts";
import {
  passState,
  remoteHead,
  skipPass,
  stateKubeOptions,
  writePassState,
} from "./state.ts";
import type { PassState } from "./state.ts";
import {
  claimWorkWindow,
  isWorkQueue,
  notWorkQueue,
  readWorkQueue,
  unchangedWork,
  workNamespace,
  workStatefulSet,
} from "./work-gate.ts";

const repo = "gwkline/homelab";
const depth = 100;
const releaseWorkflow = ".github/workflows/release.yaml";
const digestMapPath = "scripts/ci/release-digests.ts";
const releaseTitle = /^release (?<sha>[a-f0-9]{40})$/u;
const ssa = ["--server-side", "--field-manager=alchemy", "--force-conflicts"];
const eastern = DateTime.zoneMakeNamedUnsafe("America/New_York");
const desktopWindowOpen = DateTime.now.pipe(
  Effect.map((now) => {
    const hour = DateTime.getPart(DateTime.setZone(now, eastern), "hour");
    return hour >= 3 && hour < 6;
  })
);
const deferDesktop = out(
  "deferring agents/statefulset/t3code-desktop until 03:00–06:00 America/New_York\n"
);
const short = (sha: string) => sha.slice(0, 7);
const lines = (text: string) =>
  text === "" ? [] : text.replace(/\n$/u, "").split("\n");

const reconcile = Effect.fnUntraced(function* reconcile(
  manifests: readonly KubeObject[],
  work: string,
  stage: string,
  onlyLegacy: boolean
) {
  const kubeconfig = yield* resolveDeployerKubeconfig(work);
  return yield* reconcileManifests({
    kubeconfig,
    manifests,
    onlyLegacy,
    stage,
    stateDir: path.join(work, ".alchemy"),
  });
});

type ReconcileBatch = (
  ...args: Parameters<typeof reconcile>
) => Effect.Effect<
  void,
  Effect.Error<ReturnType<typeof reconcile>> | ExitCode,
  FileSystem
>;

export const DeployerReconciler = Context.Reference<ReconcileBatch>(
  "homelab/deployer/Reconciler",
  { defaultValue: () => reconcile }
);

const WorkflowRuns = Schema.Struct({
  workflow_runs: Schema.Array(
    Schema.Struct({
      conclusion: Schema.optionalKey(Schema.NullOr(Schema.String)),
      display_title: Schema.optionalKey(Schema.String),
      event: Schema.optionalKey(Schema.String),
      head_sha: Schema.String,
      id: Schema.Int,
      run_attempt: Schema.optionalKey(Schema.Int),
      status: Schema.optionalKey(Schema.NullOr(Schema.String)),
    })
  ),
});
const RegistryToken = Schema.Struct({ token: Schema.String });
const RegistryTags = Schema.Struct({
  tags: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
});
const encodePinned = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Unknown, { space: 2 })
);
const workloadIdentity = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      metadata: Schema.Struct({ generation: Schema.Int, uid: Schema.String }),
    })
  )
);
const registry = "https://ghcr.io";
const manifestTypes =
  "application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json";
const http = HttpClient.HttpClient.pipe(
  Effect.map(HttpClient.filterStatus((status) => status < 400))
);

const readRuns = Effect.fnUntraced(function* readRuns(
  workflow: "ci" | "e2e" | "release",
  pass: PassState
) {
  const client = yield* http;
  const label = workflow.toUpperCase();
  const body = yield* client
    .get(
      `https://api.github.com/repos/${repo}/actions/workflows/${workflow}.yaml/runs?branch=main&per_page=100`
    )
    .pipe(
      Effect.tap((response) =>
        Effect.sync(() => {
          const remaining = response.headers["x-ratelimit-remaining"];
          const reset = response.headers["x-ratelimit-reset"];
          if (remaining && reset) {
            pass.remaining = Number(remaining);
            pass.reset = Number(reset);
          }
        })
      ),
      Effect.flatMap((response) => response.text),
      Effect.catch(() =>
        fail(`cannot read ${label} runs from the GitHub API; applying nothing`)
      )
    );
  const runs = yield* Schema.decodeEffect(Schema.fromJsonString(WorkflowRuns))(
    body
  ).pipe(
    Effect.catch(() =>
      fail(`cannot parse ${label} runs from the GitHub API; applying nothing`)
    )
  );
  const records = runs.workflow_runs.toSorted(
    (a, b) => b.id - a.id || (b.run_attempt ?? 1) - (a.run_attempt ?? 1)
  );
  return records
    .filter(
      ({ event }) =>
        workflow !== "e2e" || event === "push" || event === "workflow_dispatch"
    )
    .flatMap(
      ({
        head_sha,
        status,
        conclusion,
        display_title,
        event,
        id,
        run_attempt,
      }) => {
        const sha =
          workflow === "release"
            ? event === "workflow_run" &&
              releaseTitle.exec(display_title ?? "")?.groups?.sha
            : head_sha;
        return sha
          ? [
              {
                attempt: run_attempt ?? 1,
                conclusion: conclusion ?? "none",
                id,
                sha,
                status: status ?? "none",
              },
            ]
          : [];
      }
    );
});

const workflowState = (
  head: string,
  records: readonly { sha: string; status: string; conclusion: string }[]
) => {
  const latest = records.find(({ sha }) => sha === head);
  if (!latest) {
    return "not started";
  }
  return latest.status === "completed" ? latest.conclusion : latest.status;
};

const newestRunPassed = (
  records: readonly { sha: string; status: string; conclusion: string }[]
) => {
  const passed = new Map<string, boolean>();
  for (const run of records) {
    if (!passed.has(run.sha)) {
      passed.set(
        run.sha,
        run.status === "completed" && run.conclusion === "success"
      );
    }
  }
  return passed;
};

const DeployedRevisions = Schema.fromJsonString(
  Schema.Struct({
    items: Schema.Array(
      Schema.Struct({
        metadata: Schema.Struct({
          annotations: Schema.optionalKey(
            Schema.Record(Schema.String, Schema.String)
          ),
        }),
      })
    ),
  })
);

const requireForwardRevision = Effect.fnUntraced(
  function* requireForwardRevision(sha: string, cwd: string) {
    const revisions = new Set<string>();
    for (const [namespace, kinds] of [
      ["agents", "deployments,statefulsets"],
      ["work", "statefulsets"],
      ["email-agent", "deployments"],
    ] as const) {
      const live = yield* check(
        yield* command(
          "kubectl",
          ["-n", namespace, "get", kinds, "-o", "json"],
          { cwd }
        )
      );
      const { items } = yield* Schema.decodeEffect(DeployedRevisions)(live);
      for (const { metadata } of items) {
        const revision = metadata.annotations?.["deployer.homelab/revision"];
        if (revision && revision !== sha) {
          revisions.add(revision);
        }
      }
    }
    for (const revision of revisions) {
      if (!/^[0-9a-f]{40}$/u.test(revision)) {
        return yield* fail(
          "cannot verify a live workload revision; applying nothing"
        );
      }
      const ancestry = yield* command(
        "git",
        ["merge-base", "--is-ancestor", revision, sha],
        { cwd }
      );
      if (ancestry.exitCode !== 0) {
        return yield* fail(
          `${short(sha)} does not advance live revision ${short(revision)}; applying nothing`
        );
      }
    }
  }
);

const readLiveWorkload = (namespace: string, workload: string, cwd: string) =>
  command(
    "kubectl",
    ["-n", namespace, "get", "--ignore-not-found", workload, "-o", "json"],
    { cwd }
  ).pipe(Effect.flatMap((result) => check(result)));

const withLiveRevision = Effect.fnUntraced(function* withLiveRevision(
  object: KubeObject,
  cwd: string,
  hermesLive?: string
) {
  if (object.kind !== "Deployment" && object.kind !== "StatefulSet") {
    return object;
  }
  const live =
    hermesLive !== undefined && isLegacyHermes(object)
      ? hermesLive
      : yield* readLiveWorkload(
          object.metadata.namespace ?? "default",
          `${object.kind.toLowerCase()}/${object.metadata.name}`,
          cwd
        );
  const namespace = object.metadata.namespace ?? "default";
  if (
    live !== "" &&
    !isRequestedObject(
      live,
      "apps/v1",
      object.kind,
      namespace,
      object.metadata.name
    )
  ) {
    return yield* fail(
      `Kubernetes returned a different workload than ${namespace}/${object.kind.toLowerCase()}/${object.metadata.name}; applying nothing`
    );
  }
  return keepRevision(object, live);
});

const workloads = (objects: readonly KubeObject[]) =>
  objects.flatMap((object) => {
    const { kind, metadata } = object;
    return kind === "Deployment" || kind === "StatefulSet"
      ? [
          {
            name: `${kind.toLowerCase()}/${metadata.name}`,
            ns: metadata.namespace ?? "",
            revision: revisionOf(object),
          },
        ]
      : [];
  });

const workloadCondition = Schema.Struct({
  message: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String),
  status: Schema.String,
  type: Schema.String,
});
const stalledDeployment = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      kind: Schema.Literal("Deployment"),
      spec: Schema.Struct({
        selector: Schema.Struct({
          matchLabels: Schema.optional(
            Schema.Record(Schema.String, Schema.String)
          ),
        }),
      }),
      status: Schema.Struct({
        conditions: Schema.optional(Schema.Array(workloadCondition)),
      }),
    })
  )
);
// The scheduler message when every node fails the selector, so the hostname a
// workload is pinned to has not joined: a rebuild before the desktop enrolls.
// A pinned node that exists but is full or tainted reads differently.
const absentNodeMessage =
  /^0\/(?<nodes>\d+) nodes are available: \k<nodes> node\(s\) didn't match Pod's node affinity\/selector\./u;

const stalledStatefulSet = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      kind: Schema.Literal("StatefulSet"),
      spec: Schema.Struct({
        selector: Schema.Struct({
          matchLabels: Schema.optional(
            Schema.Record(Schema.String, Schema.String)
          ),
        }),
        template: Schema.optional(
          Schema.Struct({
            spec: Schema.Struct({
              nodeSelector: Schema.optional(
                Schema.Record(Schema.String, Schema.String)
              ),
            }),
          })
        ),
      }),
    })
  )
);
const stalledPods = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      items: Schema.Array(
        Schema.Struct({
          metadata: Schema.optional(
            Schema.Struct({
              deletionTimestamp: Schema.optional(Schema.String),
            })
          ),
          status: Schema.Struct({
            conditions: Schema.optional(Schema.Array(workloadCondition)),
            phase: Schema.optional(Schema.String),
          }),
        })
      ),
    })
  )
);

// The scheduler message for a pod that can never be placed while its
// local-path PersistentVolume stays bound to a node that is down, or for a
// cluster whose only matching nodes are NotReady. Any other Pending cause —
// a slow image pull, an unready-but-scheduled pod in a crash loop — keeps
// the full rollout wait below.
const deadNodeReason = (message: string) => {
  if (/volume node affinity conflict/u.test(message)) {
    return "volume node affinity conflict";
  }
  if (/\bnot[ -]?ready\b/u.test(message)) {
    return "node(s) not ready";
  }
  return "";
};

type StalledPod = Effect.Success<
  ReturnType<typeof stalledPods>
>["items"][number];

const evicted = ({ metadata, status }: StalledPod, now: number) =>
  Date.parse(metadata?.deletionTimestamp ?? "") < now &&
  (status.conditions ?? []).some(
    ({ reason, status: state, type }) =>
      type === "DisruptionTarget" &&
      state === "True" &&
      reason === "DeletionByTaintManager"
  );

const unschedulableMessages = (pods: readonly StalledPod[]) =>
  pods
    .filter(({ status }) => status.phase === "Pending")
    .flatMap(({ status }) => status.conditions ?? [])
    .filter(
      ({ reason, status, type }) =>
        type === "PodScheduled" &&
        status === "False" &&
        reason === "Unschedulable"
    )
    .map(({ message }) => message ?? "");

const unschedulableReason = (pods: readonly StalledPod[]) =>
  unschedulableMessages(pods)
    .map(deadNodeReason)
    .find((reason) => reason !== "") ?? "";

// A rollout the cluster itself has given up on cannot finish until a dead node
// returns; waiting would just time out and fail the whole pass. That is a
// Deployment past its progress deadline with pods that cannot be scheduled, or
// a StatefulSet whose evicted pod is overdue for deletion because no kubelet
// is left to confirm it, or whose pinned node is not in the cluster. Returns the reason to skip with, or "" to keep waiting.
const skippedRolloutReason = Effect.fnUntraced(function* skippedRolloutReason(
  ns: string,
  snapshot: string,
  cwd: string
) {
  const deployment = yield* Effect.result(stalledDeployment(snapshot));
  const stateful = stalledStatefulSet(snapshot);
  let matchLabels: Readonly<Record<string, string>> | undefined;
  if (deployment._tag === "Success") {
    const { spec, status } = deployment.success;
    const deadlineExceeded = (status.conditions ?? []).some(
      ({ reason, status: state, type }) =>
        type === "Progressing" &&
        state === "False" &&
        reason === "ProgressDeadlineExceeded"
    );
    matchLabels = deadlineExceeded ? spec.selector.matchLabels : undefined;
  } else if (stateful._tag === "Some") {
    ({ matchLabels } = stateful.value.spec.selector);
  }
  const selector = Object.entries(matchLabels ?? {})
    .map(([key, value]) => `${key}=${value}`)
    .join(",");
  if (selector === "") {
    return "";
  }
  const pods = yield* command(
    "kubectl",
    ["-n", ns, "get", "pods", "-l", selector, "-o", "json"],
    { cwd }
  );
  if (pods.exitCode !== 0) {
    yield* report(pods);
    return "";
  }
  const listed = yield* Effect.result(stalledPods(pods.stdout));
  if (listed._tag === "Failure") {
    return "";
  }
  if (stateful._tag === "Some") {
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    if (listed.success.items.some((pod) => evicted(pod, now))) {
      return "pod stuck Terminating on an unreachable node";
    }
    const host =
      stateful.value.spec.template?.spec.nodeSelector?.[
        "kubernetes.io/hostname"
      ];
    return host !== undefined &&
      unschedulableMessages(listed.success.items).some((message) =>
        absentNodeMessage.test(message)
      )
      ? `pinned node ${host} is not in the cluster`
      : "";
  }
  const deadNode = unschedulableReason(listed.success.items);
  return deadNode === "" ? "" : `pods Pending on ${deadNode}`;
});

const ghcrToken = Effect.fnUntraced(function* ghcrToken(image: string) {
  const client = yield* http;
  return yield* client
    .get(`${registry}/token?scope=repository:${image}:pull`)
    .pipe(
      Effect.flatMap(HttpClientResponse.schemaBodyJson(RegistryToken)),
      Effect.map(({ token }) => token),
      Effect.orElseSucceed(() => "")
    );
});

interface ImageCandidate {
  tag: string;
  eligible: boolean;
}

const imageTag = Effect.fnUntraced(function* imageTag(
  image: string,
  candidates: readonly ImageCandidate[]
) {
  const client = yield* http;
  const token = yield* ghcrToken(image);
  const headers = { authorization: `Bearer ${token}` };
  const cannotList = `cannot list the tags of ghcr.io/${image}; applying nothing`;
  const found = new Set<string>();
  let next = `/v2/${image}/tags/list?n=1000`;
  while (next) {
    const url = URL.parse(next, registry);
    if (url?.origin !== registry) {
      return yield* fail(cannotList);
    }
    const response = yield* client
      .get(url, { headers })
      .pipe(Effect.catch(() => fail(cannotList)));
    const { tags } = yield* HttpClientResponse.schemaBodyJson(RegistryTags)(
      response
    ).pipe(Effect.catch(() => fail(cannotList)));
    for (const tag of tags ?? []) {
      found.add(tag);
    }
    next =
      response.headers.link?.match(/^<(?<next>[^>]*)>/u)?.groups?.next ?? "";
  }
  const candidate = candidates.find(({ tag }) => found.has(tag));
  if (candidate === undefined) {
    return yield* fail(
      `no green build of ghcr.io/${image} in the last ${
        depth
      } commits; applying nothing`
    );
  }
  if (!candidate.eligible) {
    return yield* fail(
      `ghcr.io/${image}:${candidate.tag} has no successful release; applying nothing`
    );
  }
  return candidate.tag;
});

const ghcrDigest = Effect.fnUntraced(function* ghcrDigest(
  image: string,
  tag: string
) {
  const client = yield* http;
  const token = yield* ghcrToken(image);
  const cannotResolve = `cannot resolve ghcr.io/${image}:${tag}; applying nothing`;
  const response = yield* client
    .head(`${registry}/v2/${image}/manifests/${tag}`, {
      headers: { accept: manifestTypes, authorization: `Bearer ${token}` },
    })
    .pipe(Effect.catch(() => fail(cannotResolve)));
  const digest = response.headers["docker-content-digest"];
  if (!digest) {
    return yield* fail(cannotResolve);
  }
  return digest;
});

const DigestIndex = Schema.Struct({
  annotations: Schema.Record(Schema.String, Schema.String),
});
const decodeDigestMap = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Record(
      Schema.String,
      Schema.String.check(Schema.isPattern(/^sha256:[0-9a-f]{64}$/u))
    )
  )
);

const releaseDigestMap = Effect.fnUntraced(function* releaseDigestMap({
  sha,
  id,
  attempt,
}: {
  sha: string;
  id: number;
  attempt: number;
}) {
  const image = `${repo}/ops`;
  const token = yield* ghcrToken(image);
  const client = yield* http;
  const missing = `cannot read the release digest map for ${short(sha)}; applying nothing`;
  return yield* client
    .get(`${registry}/v2/${image}/manifests/release-${sha}-${id}-${attempt}`, {
      headers: { accept: manifestTypes, authorization: `Bearer ${token}` },
    })
    .pipe(
      Effect.flatMap(HttpClientResponse.schemaBodyJson(DigestIndex)),
      Effect.flatMap(({ annotations }) =>
        Effect.gen(function* decodeMap() {
          if (annotations["io.homelab.release.revision"] !== sha) {
            return yield* fail(missing);
          }
          return yield* decodeDigestMap(
            annotations["io.homelab.release.digests"]
          );
        })
      ),
      Effect.catch(() => fail(missing))
    );
});

type ImageSource =
  | { candidates: readonly ImageCandidate[] }
  | { digests: Readonly<Record<string, string>> };

const syncWorkload = Effect.fnUntraced(function* syncWorkload(
  ns: string,
  name: string,
  revision: string,
  cwd: string
) {
  const args = ["-n", ns];
  const get = ["-n", ns, "get", name, "-o", "json"];
  const identity = Effect.fnUntraced(function* identity(input: string) {
    const [resource = "", workload = ""] = name.split("/");
    const kind = resource === "deployment" ? "Deployment" : "StatefulSet";
    if (!isRequestedObject(input, "apps/v1", kind, ns, workload)) {
      return yield* fail(
        `Kubernetes returned a different workload than ${ns}/${name}; not recording its rollout`
      );
    }
    const decoded = yield* Effect.result(workloadIdentity(input));
    if (decoded._tag === "Failure") {
      return yield* fail(`cannot read workload identity for ${ns}/${name}`);
    }
    return decoded.success.metadata;
  });
  const live = yield* check(yield* command("kubectl", get, { cwd }));
  const snapshot = yield* identity(live);
  if (settled(revision, live)) {
    return true;
  }
  const skipReason = yield* skippedRolloutReason(ns, live, cwd);
  if (skipReason !== "") {
    yield* out(
      `skip ${ns}/${name}: ${skipReason}; continuing without the rollout wait\n`
    );
    return "skipped";
  }
  yield* check(
    yield* command(
      "kubectl",
      [...args, "rollout", "status", name, "--timeout=150s"],
      { cwd }
    ),
    true
  );
  let output = "";
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const current = yield* check(yield* command("kubectl", get, { cwd }));
    const observed = yield* identity(current);
    if (
      observed.uid !== snapshot.uid ||
      observed.generation !== snapshot.generation
    ) {
      return false;
    }
    const at = DateTime.formatIso(yield* DateTime.now).replace(/\.\d+Z$/u, "Z");
    const patch = stripNewlines(
      yield* check(yield* goodRolloutPatch(revision, at, current))
    );
    if (patch === "") {
      return true;
    }
    const result = yield* spawn(
      "kubectl",
      [...args, "patch", name, "--type=merge", "-p", patch],
      { cwd },
      "combined"
    );
    output = stripNewlines(result.stdout);
    if (result.exitCode === 0) {
      yield* out(`${output}\n`);
      return true;
    }
    if (!output.startsWith("Error from server (Conflict):")) {
      break;
    }
  }
  yield* err(`${output}\n`);
  return false;
});

const pinnedManifests = Effect.fnUntraced(function* pinnedManifests(
  objects: readonly KubeObject[],
  source: ImageSource,
  sha: string
) {
  const pins: Record<string, string> = {};
  for (const imageRepo of yield* deployerImageRepos(objects)) {
    const image = imageRepo.slice("ghcr.io/".length);
    let digest;
    if ("digests" in source) {
      digest = source.digests[imageRepo];
      if (!digest) {
        return yield* fail(
          `release ${short(sha)} does not bind ${imageRepo}; applying nothing`
        );
      }
      yield* out(`${imageRepo}@${digest} from release ${short(sha)}\n`);
    } else {
      const tag = yield* imageTag(image, source.candidates);
      digest = yield* ghcrDigest(image, tag);
      yield* out(`ghcr.io/${image}:${tag} -> ${digest}\n`);
    }
    pins[imageRepo] = `${imageRepo}@${digest}`;
  }

  const digests = yield* Schema.decodeEffect(ImageDigests)(pins);
  return yield* deployerObjects(
    sha,
    yield* pinDeployerImages(objects, digests)
  );
});

const applyBatch = Effect.fnUntraced(function* applyBatch(
  objects: readonly KubeObject[],
  source: ImageSource,
  sha: string,
  work: string,
  cwd: string,
  options: { window?: Effect.Effect<boolean>; hermesLive?: string } = {}
) {
  const { hermesLive, window } = options;
  const fs = yield* FileSystem;
  const pinned = path.join(work, "pinned.json");
  const decorated = yield* pinnedManifests(objects, source, sha);
  const keepLive = (object: KubeObject) =>
    withLiveRevision(object, cwd, hermesLive);
  const manifests = yield* Effect.all(decorated.map(keepLive));
  yield* fs.writeFileString(
    pinned,
    yield* encodePinned({ apiVersion: "v1", items: manifests, kind: "List" })
  );
  const diff = yield* report(
    yield* command("kubectl", ["diff", ...ssa, "-f", pinned], { cwd }),
    true
  );
  if (diff.exitCode !== 0 && diff.exitCode !== 1) {
    return yield* fail("server-side dry run failed; applying nothing");
  }
  if (window && !(yield* window)) {
    yield* deferDesktop;
    return [];
  }
  const onlyLegacy = diff.exitCode === 0;
  const reconcileBatch = yield* DeployerReconciler;
  yield* reconcileBatch(
    manifests,
    work,
    window ? "desktop" : "regular",
    onlyLegacy
  );
  if (onlyLegacy) {
    yield* out(`${short(sha)}: no changes\n`);
  }
  return workloads(manifests);
});

// An answer for another object must not decide whether Work needs approval.
const checkWorkAnswers = Effect.fnUntraced(function* checkWorkAnswers(
  answers: readonly { exitCode: number; stdout: string }[],
  name: string
) {
  for (const answer of answers) {
    if (
      answer.exitCode === 0 &&
      isAnotherObject(
        answer.stdout,
        "apps/v1",
        "StatefulSet",
        workNamespace,
        name
      )
    ) {
      return yield* fail(
        `Kubernetes returned a different workload than ${workNamespace}/${workStatefulSet}; applying nothing to it`
      );
    }
  }
});

const applyWork = Effect.fnUntraced(function* applyWork(
  objects: readonly KubeObject[],
  source: ImageSource,
  sha: string,
  work: string,
  cwd: string,
  pass: PassState
) {
  if (objects.length === 0) {
    return [];
  }
  const manifests = yield* pinnedManifests(objects, source, sha);
  const [manifest] = manifests;
  if (
    manifests.length !== 1 ||
    !manifest ||
    manifest.kind !== "StatefulSet" ||
    manifest.metadata.namespace !== workNamespace ||
    `statefulset/${manifest.metadata.name}` !== workStatefulSet
  ) {
    return yield* fail("unexpected manifest in the Work T3 deployer batch");
  }
  const live = yield* command(
    "kubectl",
    ["-n", workNamespace, "get", workStatefulSet, "-o", "json"],
    { cwd }
  );
  // Compare server-defaulted templates, including admission and SSA pruning,
  // rather than comparing the rendered YAML directly with a live template.
  const projected = yield* command(
    "kubectl",
    [
      "-n",
      workNamespace,
      "apply",
      ...ssa,
      "--dry-run=server",
      "-f",
      "-",
      "-o",
      "json",
    ],
    { cwd, stdin: yield* encodePinned(manifest) }
  );
  yield* checkWorkAnswers([live, projected], manifest.metadata.name);
  const unchanged =
    live.exitCode === 0 && projected.exitCode === 0
      ? yield* unchangedWork(live.stdout, projected.stdout)
      : undefined;
  if (unchanged) {
    // Do not apply or retire old field ownership without approval: retirement
    // can prune fields that the projected alchemy apply still retains.
    pass.workT3code = "reconciled";
    return unchanged.revision
      ? [
          {
            name: workStatefulSet,
            ns: workNamespace,
            revision: unchanged.revision,
          },
        ]
      : [];
  }

  if (projected.exitCode !== 0) {
    pass.workT3code = "deferred";
    yield* out(
      `deferring ${workNamespace}/${workStatefulSet}: server-side dry run failed\n`
    );
    return [];
  }
  const options = yield* stateKubeOptions(process.env);
  const queue = yield* readWorkQueue(options);
  if (queue.exitCode === 0 && !isWorkQueue(queue.stdout)) {
    return yield* fail(notWorkQueue);
  }
  const approval =
    queue.exitCode === 0
      ? yield* claimWorkWindow(queue.stdout, options)
      : undefined;
  if (approval && !isWorkQueue(approval.queue)) {
    return yield* fail(notWorkQueue);
  }
  if (
    !approval ||
    DateTime.toEpochMillis(yield* DateTime.now) >= approval.end
  ) {
    pass.workT3code = "deferred";
    yield* out(
      `deferring ${workNamespace}/${workStatefulSet}: pod template changed or could not be verified; no open, unused maintenance approval\n`
    );
    return [];
  }

  const reconcileBatch = yield* DeployerReconciler;
  yield* reconcileBatch(manifests, work, "workT3code", false);
  pass.workT3code = "reconciled";
  yield* writePassState(pass);
  return workloads(manifests);
});

const applyRegular = Effect.fnUntraced(function* applyRegular(
  regular: readonly KubeObject[],
  source: ImageSource,
  sha: string,
  work: string,
  cwd: string,
  pass: PassState
) {
  let hold: string | undefined;
  let hermesLive: string | undefined;
  if (regular.some(isLegacyHermes)) {
    hermesLive = yield* readLiveWorkload(
      hermesNamespace,
      hermesStatefulSet,
      cwd
    );
    if (hermesLive !== "") {
      const annotation = yield* readHermesHoldAnnotation(hermesLive).pipe(
        Effect.catch((error) =>
          fail(`cannot verify legacy Hermes hold; applying nothing: ${error}`)
        )
      );
      hold = parseHermesHold(annotation);
    }
  }
  const batch = hold
    ? regular.filter((object) => !isLegacyHermes(object))
    : regular;
  if (hold) {
    yield* out(`holding ${hermesNamespace}/${hermesStatefulSet}: ${hold}\n`);
    pass.legacyHermes = "held";
  }
  return batch.length === 0
    ? []
    : yield* applyBatch(
        batch,
        source,
        sha,
        work,
        cwd,
        hermesLive === undefined ? {} : { hermesLive }
      );
});

const fullPass = (work: string, pass: PassState) =>
  Effect.gen(function* deploy() {
    const fs = yield* FileSystem;
    yield* fs.remove(work, { force: true, recursive: true });
    yield* fs.makeDirectory(work, { recursive: true });
    const cwd = path.join(work, "repo");
    yield* check(
      yield* command("git", [
        "clone",
        "-q",
        "--filter=blob:none",
        "--no-checkout",
        `https://github.com/${repo}.git`,
        cwd,
      ]),
      true
    );
    const commits = lines(
      yield* check(
        yield* command(
          "git",
          ["rev-list", "--first-parent", `--max-count=${depth}`, "HEAD"],
          { cwd }
        )
      )
    );
    const ci = yield* readRuns("ci", pass);
    const e2e = yield* readRuns("e2e", pass);
    const cutover = (yield* check(
      yield* command(
        "git",
        [
          "log",
          "--first-parent",
          "-1",
          "--diff-filter=A",
          "--format=%H",
          "HEAD",
          "--",
          releaseWorkflow,
        ],
        { cwd }
      )
    )).trim();
    const release = cutover ? yield* readRuns("release", pass) : [];
    const published = release.filter(
      ({ conclusion, status }) =>
        status === "completed" && conclusion === "success"
    );
    const cutoverIndex = commits.indexOf(cutover);
    const imageEligible = (sha: string, index: number) =>
      !cutover ||
      (cutoverIndex !== -1 && index > cutoverIndex) ||
      published.some((run) => run.sha === sha);
    const green = new Set(
      ci
        .filter(({ conclusion }) => conclusion === "success")
        .map(({ sha }) => sha)
    );
    const newestE2ePassed = newestRunPassed(e2e);
    const head = commits[0] ?? "";
    yield* out(
      `main @ ${short(head)}: newest ci run ${workflowState(head, ci)}\n`
    );
    yield* out(
      `main @ ${short(head)}: newest e2e run ${workflowState(head, e2e)}\n`
    );
    if (cutover) {
      yield* out(
        `main @ ${short(head)}: newest release run ${workflowState(head, release)}\n`
      );
    }
    const index = commits.findIndex(
      (sha) => green.has(sha) && newestE2ePassed.get(sha)
    );
    const sha = commits[index];
    if (sha === undefined) {
      return yield* fail(
        `no commit in the last ${depth} on main has green ci and e2e with published images; applying nothing`
      );
    }
    if (!imageEligible(sha, index)) {
      return yield* fail(
        `${short(sha)} has no successful release; applying nothing`
      );
    }
    yield* requireForwardRevision(sha, cwd);
    const digestMapCutover = cutover
      ? (yield* check(
          yield* command(
            "git",
            [
              "log",
              "--first-parent",
              "-1",
              "--diff-filter=A",
              "--format=%H",
              "HEAD",
              "--",
              digestMapPath,
            ],
            { cwd }
          )
        )).trim()
      : "";
    const digestMapIndex = commits.indexOf(digestMapCutover);
    const releaseRecord = published.find((run) => run.sha === sha);
    const needsDigestMap =
      digestMapCutover && (digestMapIndex === -1 || index <= digestMapIndex);
    const source: ImageSource = needsDigestMap
      ? {
          digests: yield* releaseRecord
            ? releaseDigestMap(releaseRecord)
            : fail(
                `${short(sha)} has no successful release record; applying nothing`
              ),
        }
      : {
          candidates: commits.slice(index).flatMap((commit, offset) =>
            green.has(commit)
              ? [
                  {
                    eligible: imageEligible(commit, index + offset),
                    tag: `sha-${short(commit)}`,
                  },
                ]
              : []
          ),
        };
    yield* out(
      `deploying ${short(sha)}: the newest commit with successful ci and e2e runs\n`
    );
    const sparse = `${[
      ...Object.keys(deployerTargets).map((dir) => `/${dir}/`),
      "/deploy/components/",
    ].join("\n")}\n`;
    const checkout = yield* report(
      yield* command(
        "git",
        ["sparse-checkout", "set", "--no-cone", "--stdin"],
        { cwd, stdin: sparse }
      ),
      true
    );
    if (checkout.exitCode !== 0) {
      return yield* Effect.fail(new ExitCode(1));
    }
    yield* check(
      yield* command(
        "git",
        ["-c", "advice.detachedHead=false", "checkout", "-q", sha],
        { cwd }
      ),
      true
    );

    const { regular, desktop, workT3code } = yield* renderDeployerBatches(
      cwd
    ).pipe(
      Effect.catchTag("KustomizeError", ({ exitCode, stderr }) =>
        err(stderr).pipe(Effect.andThen(Effect.fail(new ExitCode(exitCode))))
      )
    );
    const pending = yield* applyRegular(regular, source, sha, work, cwd, pass);
    const desktopResult = yield* Effect.result(
      Effect.gen(function* deployDesktop() {
        if (desktop.length === 0) {
          return [];
        }
        if (!(yield* desktopWindowOpen)) {
          yield* deferDesktop;
          return [];
        }
        return yield* applyBatch(desktop, source, sha, work, cwd, {
          window: desktopWindowOpen,
        });
      })
    );
    if (desktopResult._tag === "Success") {
      pending.push(...desktopResult.success);
    }
    const workResult = yield* Effect.result(
      applyWork(workT3code, source, sha, work, cwd, pass)
    );
    if (workResult._tag === "Success") {
      pending.push(...workResult.success);
    }

    const results = yield* Effect.forEach(
      pending,
      ({ name, ns, revision }) =>
        syncWorkload(ns, name, revision, cwd).pipe(
          Effect.tap((healthy) =>
            Effect.sync(() => {
              if (
                healthy === true &&
                ns === workNamespace &&
                name === workStatefulSet
              ) {
                pass.workT3code = "healthy";
              }
            })
          ),
          Effect.catch((error) =>
            error instanceof ExitCode
              ? Effect.succeed(false)
              : err(`${String(error)}\n`).pipe(Effect.as(false))
          )
        ),
      { concurrency: "unbounded" }
    );
    if (desktopResult._tag === "Failure") {
      return yield* Effect.fail(desktopResult.failure);
    }
    if (workResult._tag === "Failure") {
      return yield* Effect.fail(workResult.failure);
    }
    if (results.includes(false)) {
      return yield* Effect.fail(new ExitCode(1));
    }
    pass.status = sha === head && head === pass.head ? "done" : "pending";
  });

export const deployProgram = (work = "/tmp/deployer") =>
  Effect.gen(function* guardedDeploy() {
    const head = yield* remoteHead;
    const { previous, rollback, window } = yield* passState;
    const now = yield* DateTime.now;
    if (previous && skipPass(previous, head, rollback, now, window)) {
      yield* out(
        `main @ ${short(head)}: last check ${previous.status}; not due again yet\n`
      );
      // A skipped pass must not read as a recovery of the failed one.
      return previous.status === "failed"
        ? yield* Effect.fail(new ExitCode(1))
        : undefined;
    }
    const at = DateTime.formatIso(now);
    const pass: PassState = {
      checked: at,
      head,
      ...(previous?.remaining === undefined
        ? {}
        : { remaining: previous.remaining }),
      ...(previous?.reset === undefined ? {} : { reset: previous.reset }),
      rollback,
      seen: previous?.head === head ? previous.seen : at,
      status: "failed",
      ...(window === undefined ? {} : { window }),
    };
    yield* writePassState(pass);
    yield* fullPass(work, pass).pipe(Effect.ensuring(writePassState(pass)));
  });

runMain(
  import.meta.url,
  Effect.suspend(() => deployProgram()).pipe(
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" })
  ),
  import.meta.main
);
