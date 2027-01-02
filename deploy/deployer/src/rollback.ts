import { DateTime, Effect } from "effect";

import {
  hermesNamespace,
  hermesStatefulSet,
  parseHermesHold,
  readHermesHoldAnnotation,
} from "./hermes-hold.ts";
import {
  check,
  command,
  confirmedRollbackPatch,
  err,
  ExitCode,
  fail,
  jq,
  report,
  rollbackManifest,
  runMain,
  spawn,
  statefulRollbackPods,
  stripNewlines,
} from "./shared.ts";
import {
  claimWorkWindow,
  workNamespace,
  workStatefulSet,
} from "./work-gate.ts";

const workApprovalRequired =
  "Work T3 rollback needs an open, unused maintenance approval.";

const queueArgs = ["-n", "agents"];
const configMap = "deployer-rollback";
const timeout = "--request-timeout=10s";
const getJson = (namespace: string, resource: string) =>
  command("kubectl", ["-n", namespace, "get", resource, "-o", "json", timeout]);
const jqValue = (args: readonly string[], input: string) =>
  jq(args, input).pipe(
    Effect.flatMap((result) => check(result)),
    Effect.map(stripNewlines)
  );

const finish = Effect.fnUntraced(function* finish(
  queue: string,
  id: string,
  state: "applied" | "failed",
  message: string
) {
  const patch = yield* jqValue(
    [
      "-c",
      "--arg",
      "id",
      id,
      "--arg",
      "state",
      state,
      "--arg",
      "message",
      message,
      `{
    metadata: {resourceVersion: .metadata.resourceVersion},
    data: {outcome: ({id: $id, state: $state, message: $message} | tojson)}
  }`,
    ],
    queue
  );
  yield* check(
    yield* command("kubectl", [
      ...queueArgs,
      "patch",
      "configmap",
      configMap,
      "--type=merge",
      "-p",
      patch,
    ]),
    true
  );
  if (state === "failed") {
    return yield* Effect.fail(new ExitCode(1));
  }
});

const applyRollback = (namespace: string, stdin: string, dryRun = false) =>
  command(
    "kubectl",
    [
      "-n",
      namespace,
      "apply",
      "--server-side",
      "--field-manager=alchemy",
      "--force-conflicts",
      "-f",
      "-",
      "-o",
      "json",
      timeout,
      ...(dryRun ? ["--dry-run=server"] : []),
    ],
    { stdin }
  );

const differentWorkload =
  "Kubernetes returned a different workload than the one requested. The workload was not changed.";
const writeUnverified =
  "The rollback write was sent, but Kubernetes then answered with something other than the requested workload, so the result could not be verified. Check the workload before retrying.";

// The UID, history and intent checks only compare the returned object with
// itself and the request's UID, so a response for another workload would pass
// them and steer the next step.
const isRequestedWorkload = Effect.fnUntraced(function* isRequestedWorkload(
  request: string,
  returned: string,
  sameUid = false
) {
  const same = yield* jq(
    [
      "-e",
      "--argjson",
      "request",
      request,
      `.apiVersion == "apps/v1" and .kind == $request.app.kind and
      .metadata.name == $request.app.name and
      .metadata.namespace == $request.app.namespace and
      (${sameUid ? ".metadata.uid == $request.app.uid" : "true"})`,
    ],
    returned
  );
  return same.exitCode === 0;
});

const checkRequestedWorkload = Effect.fnUntraced(
  function* checkRequestedWorkload(
    queue: string,
    id: string,
    request: string,
    returned: string,
    message = differentWorkload,
    sameUid = false
  ) {
    if (!(yield* isRequestedWorkload(request, returned, sameUid))) {
      return yield* finish(queue, id, "failed", message);
    }
  }
);

// Pod names from the list go into a raw delete path under the requested
// namespace, so the list must hold only pods of that namespace.
const isRequestedPodList = Effect.fnUntraced(function* isRequestedPodList(
  namespace: string,
  returned: string
) {
  const same = yield* jq(
    [
      "-e",
      "--arg",
      "namespace",
      namespace,
      `(.items | type) == "array" and all(.items[];
      .apiVersion == "v1" and .kind == "Pod" and .metadata.namespace == $namespace and
      (.metadata.name | type == "string" and test("^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$")))`,
    ],
    returned
  );
  return same.exitCode === 0;
});

const notQueue =
  "Kubernetes returned something other than the rollback queue; changing nothing more";

const isRollbackQueue = Effect.fnUntraced(function* isRollbackQueue(
  returned: string
) {
  const same = yield* jq(
    [
      "-e",
      "--arg",
      "name",
      configMap,
      `.apiVersion == "v1" and .kind == "ConfigMap" and
      .metadata.name == $name and .metadata.namespace == "agents"`,
    ],
    returned
  );
  return same.exitCode === 0;
});

const recoverStateful = Effect.fnUntraced(function* recoverStateful(
  namespace: string,
  workload: string,
  generation: string,
  id: string,
  expectedUid: string,
  request: string,
  beforeDelete: Effect.Effect<
    boolean,
    | Effect.Error<ReturnType<typeof claimWorkWindow>>
    | Effect.Error<ReturnType<typeof isRollbackQueue>>
    | Effect.Error<ReturnType<typeof fail>>,
    | Effect.Services<ReturnType<typeof claimWorkWindow>>
    | Effect.Services<ReturnType<typeof isRollbackQueue>>
  >
) {
  const waited = yield* report(
    yield* command("kubectl", [
      "-n",
      namespace,
      "wait",
      workload,
      `--for=jsonpath={.status.observedGeneration}=${generation}`,
      "--timeout=30s",
    ]),
    true
  );
  if (waited.exitCode !== 0) {
    return 1;
  }
  const observed = yield* report(yield* getJson(namespace, workload));
  if (observed.exitCode !== 0) {
    return 1;
  }
  if (!(yield* isRequestedWorkload(request, observed.stdout))) {
    return 4;
  }
  const revision = yield* report(
    yield* jq(
      [
        "-er",
        "--arg",
        "generation",
        generation,
        "--arg",
        "id",
        id,
        "--arg",
        "uid",
        expectedUid,
        `
    select((.metadata.generation | tostring) == $generation and .status.observedGeneration == .metadata.generation and
      .metadata.uid == $uid and .metadata.annotations["deployer.homelab/rollback-id"] == $id) |
    .status.updateRevision | select(type == "string" and length > 0)
  `,
      ],
      observed.stdout
    )
  );
  if (revision.exitCode !== 0) {
    return 1;
  }
  const pods = yield* report(
    yield* command("kubectl", [
      "-n",
      namespace,
      "get",
      "pods",
      "-l",
      "controller-revision-hash",
      "-o",
      "json",
      timeout,
    ])
  );
  if (pods.exitCode !== 0) {
    return 1;
  }
  if (!(yield* isRequestedPodList(namespace, pods.stdout))) {
    return 4;
  }
  const victims = yield* report(
    yield* statefulRollbackPods(
      expectedUid,
      stripNewlines(revision.stdout),
      pods.stdout
    )
  );
  if (victims.exitCode !== 0) {
    return 1;
  }
  for (const victim of stripNewlines(victims.stdout)
    .split("\n")
    .filter(Boolean)) {
    const [name = "", uid = "", version = ""] = victim.trim().split(/\s+/u);
    const options = yield* jqValue(
      [
        "-nc",
        "--arg",
        "uid",
        uid,
        "--arg",
        "version",
        version,
        `
      {apiVersion: "v1", kind: "DeleteOptions", preconditions: {uid: $uid, resourceVersion: $version}}
    `,
      ],
      ""
    );
    if (!(yield* beforeDelete)) {
      return 3;
    }
    const deleted = yield* spawn(
      "kubectl",
      [
        "delete",
        "--raw",
        `/api/v1/namespaces/${namespace}/pods/${name}`,
        "-f",
        "-",
        timeout,
      ],
      { stdin: options },
      "stderr"
    );
    if (
      deleted.exitCode !== 0 &&
      !deleted.stderr.startsWith("Error from server (NotFound):")
    ) {
      if (deleted.stderr.startsWith("Error from server (Conflict):")) {
        return 2;
      }
      yield* err(`${stripNewlines(deleted.stderr)}\n`);
      return 1;
    }
  }
  return 0;
});

const confirmRestored = Effect.fnUntraced(function* confirmRestored(
  queue: () => string,
  request: string,
  id: string,
  namespace: string,
  workload: string,
  expectedUid: string,
  current: string,
  beforeDelete: Parameters<typeof recoverStateful>[6]
) {
  const generation = yield* jqValue(["-er", ".metadata.generation"], current);
  if (workload.startsWith("statefulset/")) {
    let status = 2;
    for (let attempt = 0; attempt < 3 && status === 2; attempt += 1) {
      status = yield* recoverStateful(
        namespace,
        workload,
        generation,
        id,
        expectedUid,
        request,
        beforeDelete
      );
    }
    if (status === 2) {
      return yield* fail(
        "Pod changed during rollback recovery; the next run will retry the pending request."
      );
    }
    if (status === 4) {
      return yield* finish(queue(), id, "failed", writeUnverified);
    }
    if (status !== 0) {
      return yield* finish(
        queue(),
        id,
        "failed",
        status === 3
          ? workApprovalRequired
          : "The deployer could not recover pods from the old StatefulSet revision."
      );
    }
  }
  const rolled = yield* report(
    yield* command("kubectl", [
      "-n",
      namespace,
      "rollout",
      "status",
      workload,
      "--timeout=150s",
    ]),
    true
  );
  if (rolled.exitCode !== 0) {
    return yield* finish(
      queue(),
      id,
      "failed",
      "The restored revision did not finish rolling out."
    );
  }
  const restored = yield* report(yield* getJson(namespace, workload));
  if (restored.exitCode !== 0) {
    return yield* finish(
      queue(),
      id,
      "failed",
      "The workload changed before the deployer could confirm the restored revision."
    );
  }
  yield* checkRequestedWorkload(
    queue(),
    id,
    request,
    restored.stdout,
    writeUnverified
  );
  const patch = yield* report(
    yield* confirmedRollbackPatch(request, generation, restored.stdout)
  );
  if (patch.exitCode !== 0) {
    return yield* finish(
      queue(),
      id,
      "failed",
      "The workload changed before the deployer could confirm the restored revision."
    );
  }
  yield* check(
    yield* command("kubectl", [
      "-n",
      namespace,
      "patch",
      workload,
      "--type=merge",
      "-p",
      stripNewlines(patch.stdout),
      timeout,
    ]),
    true
  );
  yield* finish(
    queue(),
    id,
    "applied",
    "The restored revision finished rolling out."
  );
});

const checkRollbackHold = Effect.fnUntraced(function* checkRollbackHold(
  legacyHermes: boolean,
  queue: string,
  id: string,
  live: string
) {
  if (!legacyHermes) {
    return;
  }
  const annotation = yield* Effect.result(readHermesHoldAnnotation(live));
  if (annotation._tag === "Failure") {
    return yield* finish(
      queue,
      id,
      "failed",
      `Could not verify the legacy Hermes hold. ${annotation.failure}`
    );
  }
  if (parseHermesHold(annotation.success)) {
    return yield* finish(
      queue,
      id,
      "failed",
      "Legacy Hermes is held for cutover. Follow the Hermes desktop cutover runbook to release it."
    );
  }
});

export const rollbackProgram = Effect.gen(function* rollbackProgram() {
  let queue = yield* check(
    yield* command("kubectl", [
      ...queueArgs,
      "get",
      "configmap",
      configMap,
      "-o",
      "json",
    ])
  );
  if (!(yield* isRollbackQueue(queue))) {
    return yield* fail(notQueue);
  }
  const request = yield* jqValue(
    ["-c", '.data.request // "null" | fromjson'],
    queue
  );
  if (request === "null") {
    return;
  }
  const id = yield* jqValue(
    ["-er", '.id | select(test("^[a-f0-9-]{36}$"))'],
    request
  );
  const outcome = yield* jqValue(
    ["-r", '.data.outcome // "{}" | fromjson | .id'],
    queue
  );
  if (id === outcome) {
    return;
  }
  const target = yield* report(
    yield* jq(
      [
        "-er",
        `
  .app | select(
    (.namespace == "agents" or .namespace == "work") and
    (.kind == "Deployment" or .kind == "StatefulSet") and
    (.name | test("^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$") and
      . != "console" and (startswith("console-") or startswith("factory-") | not))
  ) | [.namespace, ((.kind | ascii_downcase) + "/" + .name)] | join(" ")
  `,
      ],
      request
    )
  );
  if (target.exitCode !== 0) {
    return yield* finish(
      queue,
      id,
      "failed",
      "The workload is not eligible for rollback."
    );
  }
  const [namespace = "", workload = ""] = target.stdout.trim().split(/\s+/u);
  const legacyHermes =
    namespace === hermesNamespace && workload === hermesStatefulSet;
  const gated = namespace === workNamespace && workload === workStatefulSet;
  let approval: Effect.Success<ReturnType<typeof claimWorkWindow>>;
  const authorizeWorkMutation = Effect.gen(function* authorizeWorkMutation() {
    if (!gated) {
      return true;
    }
    if (!approval) {
      approval = yield* claimWorkWindow(queue);
      if (approval) {
        if (!(yield* isRollbackQueue(approval.queue))) {
          return yield* fail(notQueue);
        }
        ({ queue } = approval);
      }
    }
    return (
      approval !== undefined &&
      DateTime.toEpochMillis(yield* DateTime.now) < approval.end
    );
  });
  const schedule = yield* report(
    yield* command("kubectl", [
      ...queueArgs,
      "get",
      "cronjob",
      "deployer",
      "-o",
      "json",
      timeout,
    ])
  );
  if (schedule.exitCode !== 0) {
    return yield* finish(
      queue,
      id,
      "failed",
      "Could not verify the deployer is paused."
    );
  }
  const paused = yield* report(
    yield* jq(
      [
        "-e",
        `.apiVersion == "batch/v1" and .kind == "CronJob" and
      .metadata.name == "deployer" and .metadata.namespace == "agents" and
      .spec.suspend == true and ((.status.active // []) | length == 0)`,
      ],
      schedule.stdout
    )
  );
  if (paused.exitCode !== 0) {
    return yield* finish(
      queue,
      id,
      "failed",
      "The deployer must be paused and idle."
    );
  }
  const live = yield* report(yield* getJson(namespace, workload));
  if (live.exitCode !== 0) {
    return yield* finish(
      queue,
      id,
      "failed",
      "The workload could not be read."
    );
  }
  yield* checkRollbackHold(legacyHermes, queue, id, live.stdout);
  yield* checkRequestedWorkload(queue, id, request, live.stdout);
  let current = live.stdout;
  const expectedUid = yield* jqValue(["-er", ".app.uid"], request);
  const same = yield* report(
    yield* jq(
      ["-e", "--arg", "uid", expectedUid, ".metadata.uid == $uid"],
      current
    )
  );
  if (same.exitCode !== 0) {
    return yield* finish(queue, id, "failed", "The workload was replaced.");
  }
  const alreadyApplied = yield* report(
    yield* jq(
      [
        "-e",
        "--arg",
        "id",
        id,
        '.metadata.annotations["deployer.homelab/rollback-id"] == $id',
      ],
      current
    )
  );
  if (alreadyApplied.exitCode !== 0) {
    const desired = yield* report(yield* rollbackManifest(request, current));
    if (desired.exitCode !== 0) {
      return yield* finish(
        queue,
        id,
        "failed",
        "The workload or its previous good revision changed."
      );
    }
    const manifest = stripNewlines(desired.stdout);
    yield* checkRequestedWorkload(queue, id, request, manifest);
    const projected = yield* report(
      yield* applyRollback(namespace, manifest, true)
    );
    if (projected.exitCode !== 0) {
      return yield* finish(
        queue,
        id,
        "failed",
        "Kubernetes rejected the rollback dry run."
      );
    }
    yield* checkRequestedWorkload(
      queue,
      id,
      request,
      projected.stdout,
      differentWorkload,
      true
    );
    const projectedGeneration = yield* jqValue(
      ["-er", ".metadata.generation"],
      projected.stdout
    );
    const confirmation = yield* report(
      yield* confirmedRollbackPatch(
        request,
        projectedGeneration,
        projected.stdout
      )
    );
    if (confirmation.exitCode !== 0) {
      return yield* finish(
        queue,
        id,
        "failed",
        "Kubernetes would keep pod settings outside the recorded revision. The workload was not changed."
      );
    }
    if (!(yield* authorizeWorkMutation)) {
      return yield* finish(queue, id, "failed", workApprovalRequired);
    }
    const applied = yield* report(yield* applyRollback(namespace, manifest));
    if (applied.exitCode !== 0) {
      return yield* finish(
        queue,
        id,
        "failed",
        "Kubernetes did not confirm the rollback apply."
      );
    }
    yield* checkRequestedWorkload(
      queue,
      id,
      request,
      applied.stdout,
      writeUnverified,
      true
    );
    current = applied.stdout;
  }

  return yield* confirmRestored(
    () => queue,
    request,
    id,
    namespace,
    workload,
    expectedUid,
    current,
    authorizeWorkMutation
  );
});

runMain(import.meta.url, rollbackProgram, import.meta.main);
