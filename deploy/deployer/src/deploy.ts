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
  check,
  command,
  deployerObjects,
  err,
  ExitCode,
  fail,
  goodRolloutPatch,
  out,
  report,
  runMain,
  spawn,
  stripNewlines,
} from "./shared.ts";

const repo = "gwkline/homelab";
const depth = 100;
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
      event: Schema.optionalKey(Schema.String),
      head_sha: Schema.String,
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

const readRuns = Effect.fnUntraced(function* readRuns(workflow: "ci" | "e2e") {
  const client = yield* http;
  const label = workflow.toUpperCase();
  const body = yield* client
    .get(
      `https://api.github.com/repos/${repo}/actions/workflows/${workflow}.yaml/runs?branch=main&per_page=100`
    )
    .pipe(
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
  return runs.workflow_runs
    .filter(
      ({ event }) =>
        workflow !== "e2e" || event === "push" || event === "workflow_dispatch"
    )
    .map(({ head_sha, status, conclusion }) => ({
      conclusion: conclusion ?? "none",
      sha: head_sha,
      status: status ?? "none",
    }));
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

const workloads = (objects: readonly KubeObject[]) =>
  objects.flatMap(({ kind, metadata }) =>
    kind === "Deployment" || kind === "StatefulSet"
      ? [
          {
            name: `${kind.toLowerCase()}/${metadata.name}`,
            ns: metadata.namespace ?? "",
          },
        ]
      : []
  );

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
const stalledPods = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      items: Schema.Array(
        Schema.Struct({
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

// A rollout the cluster itself has given up on (ProgressDeadlineExceeded)
// whose pods are all still Pending and Unschedulable on a dead node cannot
// finish until the node returns; waiting would just time out and fail the
// whole pass. Returns the scheduling reason to skip with, or "" to keep
// waiting.
const skippedRolloutReason = Effect.fnUntraced(function* skippedRolloutReason(
  ns: string,
  snapshot: string,
  cwd: string
) {
  const decoded = yield* Effect.result(stalledDeployment(snapshot));
  if (decoded._tag === "Failure") {
    return "";
  }
  const { spec, status } = decoded.success;
  const deadlineExceeded = (status.conditions ?? []).some(
    ({ reason, status: state, type }) =>
      type === "Progressing" &&
      state === "False" &&
      reason === "ProgressDeadlineExceeded"
  );
  const selector = Object.entries(spec.selector.matchLabels ?? {})
    .map(([key, value]) => `${key}=${value}`)
    .join(",");
  if (!deadlineExceeded || selector === "") {
    return "";
  }
  const pods = yield* report(
    yield* command(
      "kubectl",
      ["-n", ns, "get", "pods", "-l", selector, "-o", "json"],
      {
        cwd,
      }
    )
  );
  if (pods.exitCode !== 0) {
    return "";
  }
  const listed = yield* Effect.result(stalledPods(pods.stdout));
  if (listed._tag === "Failure") {
    return "";
  }
  for (const { status: podStatus } of listed.success.items) {
    if (podStatus.phase !== "Pending") {
      continue;
    }
    for (const {
      message,
      reason,
      status: state,
      type,
    } of podStatus.conditions ?? []) {
      if (
        type === "PodScheduled" &&
        state === "False" &&
        reason === "Unschedulable"
      ) {
        const deadNode = deadNodeReason(message ?? "");
        if (deadNode !== "") {
          return deadNode;
        }
      }
    }
  }
  return "";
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

const imageTag = Effect.fnUntraced(function* imageTag(
  image: string,
  candidates: readonly string[]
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
  const tag = candidates.find((candidate) => found.has(candidate));
  if (tag === undefined) {
    return yield* fail(
      `no green build of ghcr.io/${image} in the last ${
        depth
      } commits; applying nothing`
    );
  }
  return tag;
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

const syncWorkload = Effect.fnUntraced(function* syncWorkload(
  ns: string,
  name: string,
  sha: string,
  cwd: string
) {
  const args = ["-n", ns];
  const get = ["-n", ns, "get", name, "-o", "json"];
  const identity = Effect.fnUntraced(function* identity(input: string) {
    const decoded = yield* Effect.result(workloadIdentity(input));
    if (decoded._tag === "Failure") {
      return yield* fail(`cannot read workload identity for ${ns}/${name}`);
    }
    return decoded.success.metadata;
  });
  const live = yield* check(yield* command("kubectl", get, { cwd }));
  const snapshot = yield* identity(live);
  const skipReason = yield* skippedRolloutReason(ns, live, cwd);
  if (skipReason !== "") {
    yield* out(
      `skip ${ns}/${name}: pods Pending on ${skipReason}; continuing without the rollout wait\n`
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
      yield* check(yield* goodRolloutPatch(sha, at, current))
    );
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

const applyBatch = Effect.fnUntraced(function* applyBatch(
  objects: readonly KubeObject[],
  candidates: readonly string[],
  sha: string,
  work: string,
  cwd: string,
  window?: Effect.Effect<boolean>
) {
  const fs = yield* FileSystem;
  const pins: Record<string, string> = {};
  for (const imageRepo of yield* deployerImageRepos(objects)) {
    const image = imageRepo.slice("ghcr.io/".length);
    const tag = yield* imageTag(image, candidates);
    const digest = yield* ghcrDigest(image, tag);
    yield* out(`ghcr.io/${image}:${tag} -> ${digest}\n`);
    pins[imageRepo] = `${imageRepo}@${digest}`;
  }

  const pinned = path.join(work, "pinned.json");
  const digests = yield* Schema.decodeEffect(ImageDigests)(pins);
  const manifests = yield* deployerObjects(
    sha,
    yield* pinDeployerImages(objects, digests)
  );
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

export const deployProgram = (work = "/tmp/deployer") =>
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
    const ci = yield* readRuns("ci");
    const e2e = yield* readRuns("e2e");
    const green = new Set(
      ci
        .filter(({ conclusion }) => conclusion === "success")
        .map(({ sha }) => sha)
    );
    const newestE2ePassed = new Map<string, boolean>();
    for (const run of e2e) {
      if (!newestE2ePassed.has(run.sha)) {
        newestE2ePassed.set(
          run.sha,
          run.status === "completed" && run.conclusion === "success"
        );
      }
    }
    const head = commits[0] ?? "";
    yield* out(
      `main @ ${short(head)}: newest ci run ${workflowState(head, ci)}\n`
    );
    yield* out(
      `main @ ${short(head)}: newest e2e run ${workflowState(head, e2e)}\n`
    );
    const index = commits.findIndex(
      (sha) => green.has(sha) && newestE2ePassed.get(sha)
    );
    const sha = commits[index];
    if (sha === undefined) {
      return yield* fail(
        `no commit in the last ${depth} on main has green ci and e2e; applying nothing`
      );
    }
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

    const { regular, desktop } = yield* renderDeployerBatches(cwd).pipe(
      Effect.catchTag("KustomizeError", ({ exitCode, stderr }) =>
        err(stderr).pipe(Effect.andThen(Effect.fail(new ExitCode(exitCode))))
      )
    );
    const candidates = commits
      .slice(index)
      .filter((commit) => green.has(commit))
      .map((commit) => `sha-${short(commit)}`);
    const pending =
      regular.length === 0
        ? []
        : yield* applyBatch(regular, candidates, sha, work, cwd);
    const desktopResult = yield* Effect.result(
      Effect.gen(function* deployDesktop() {
        if (desktop.length === 0) {
          return [];
        }
        if (!(yield* desktopWindowOpen)) {
          yield* deferDesktop;
          return [];
        }
        return yield* applyBatch(
          desktop,
          candidates,
          sha,
          work,
          cwd,
          desktopWindowOpen
        );
      })
    );
    if (desktopResult._tag === "Success") {
      pending.push(...desktopResult.success);
    }

    const results = yield* Effect.forEach(
      pending,
      ({ name, ns }) =>
        syncWorkload(ns, name, sha, cwd).pipe(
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
    if (results.includes(false)) {
      return yield* Effect.fail(new ExitCode(1));
    }
  });

runMain(
  import.meta.url,
  Effect.suspend(() => deployProgram()).pipe(
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" })
  ),
  import.meta.main
);
