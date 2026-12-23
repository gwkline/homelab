import type { Process } from "@homelab/process";
import {
  Clock,
  Console,
  Context,
  DateTime,
  Duration,
  Effect,
  Layer,
  Ref,
  Schema,
  Semaphore,
} from "effect";

import {
  condition,
  DrillPod,
  kubectl,
  list,
  Node,
  nodeTaints,
  ref,
} from "./census.ts";
import { DrillError } from "./errors.ts";

const EndpointSlice = Schema.Struct({
  endpoints: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        conditions: Schema.optionalKey(
          Schema.Struct({
            ready: Schema.optionalKey(Schema.Boolean),
            terminating: Schema.optionalKey(Schema.Boolean),
          })
        ),
        targetRef: Schema.optionalKey(
          Schema.NullOr(
            Schema.Struct({ uid: Schema.optionalKey(Schema.String) })
          )
        ),
      })
    )
  ),
  metadata: Schema.Struct({
    labels: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  }),
});

export const endpoints = (
  slices: readonly (typeof EndpointSlice.Type)[],
  podUid: string
) =>
  new Set(
    slices.flatMap((slice) => {
      const service = slice.metadata.labels?.["kubernetes.io/service-name"];
      return service &&
        slice.endpoints?.some(
          (endpoint) =>
            endpoint.targetRef?.uid === podUid &&
            endpoint.conditions?.ready === true &&
            !endpoint.conditions.terminating
        )
        ? [service]
        : [];
    })
  );

export const lostTaints = (node: typeof Node.Type) =>
  (node.spec.taints ?? []).filter(
    (taint) => taint.effect === "NoExecute" && nodeTaints.has(taint.key)
  );

export class HttpProbe extends Context.Service<
  HttpProbe,
  {
    readonly check: (url: string) => Effect.Effect<boolean>;
  }
>()("homelab/failover-drill/HttpProbe") {
  static readonly layer = Layer.succeed(HttpProbe, {
    check: Effect.fnUntraced(function* check(url: string) {
      const signal = AbortSignal.any([
        yield* Effect.abortSignal,
        AbortSignal.timeout(900),
      ]);
      const response = yield* Effect.tryPromise({
        catch: () => false,
        try: () =>
          fetch(url, {
            redirect: "manual",
            signal,
          }),
      }).pipe(Effect.orElseSucceed(() => null));
      if (!response) {
        return false;
      }
      if (response.status >= 200 && response.status < 300) {
        return yield* Effect.tryPromise({
          catch: () => false,
          try: () => response.arrayBuffer(),
        }).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false)
        );
      }
      yield* Effect.ignore(
        Effect.tryPromise({
          catch: () => false,
          try: () => response.body?.cancel() ?? Promise.resolve(),
        })
      );
      return false;
    }, Effect.scoped),
  });
}

const timestamp = DateTime.now.pipe(Effect.map(DateTime.formatIso));
export const emit = (record: Readonly<Record<string, unknown>>) =>
  Console.log(JSON.stringify(record));
type Output = (
  record: Readonly<Record<string, unknown>>
) => Effect.Effect<void>;

export const Timeline = Effect.fnUntraced(function* Timeline(
  output: Output = emit
) {
  const origin = yield* Clock.monotonicTimeNanos;
  const events = yield* Ref.make(new Set<string>());
  const lock = yield* Semaphore.make(1);
  const elapsed = Clock.monotonicTimeNanos.pipe(
    Effect.map((now) => Number(now - origin) / 1e9)
  );
  const write = Effect.fnUntraced(function* write(
    event: string,
    fields: Readonly<Record<string, unknown>> = {}
  ) {
    const observedAt = yield* timestamp;
    const elapsedSeconds = Math.round((yield* elapsed) * 1000) / 1000;
    yield* output({ elapsedSeconds, event, observedAt, ...fields });
  });
  const record = Effect.fnUntraced(function* record(
    event: string,
    fields: Readonly<Record<string, unknown>> = {}
  ) {
    const seen = yield* Ref.get(events);
    if (!seen.has(event)) {
      yield* write(event, fields);
      yield* Ref.set(events, new Set([...seen, event]));
    }
  });
  return {
    elapsed,
    hasAll: (...names: readonly string[]) =>
      Ref.get(events).pipe(
        Effect.map((seen) => names.every((name) => seen.has(name)))
      ),
    record: (event: string, fields?: Readonly<Record<string, unknown>>) =>
      lock.withPermit(record(event, fields)),
    write: (event: string, fields?: Readonly<Record<string, unknown>>) =>
      lock.withPermit(write(event, fields)),
  };
});

export const recoveryState = Ref.make({
  endpointSeen: false,
  generation: 0,
  recovered: false,
});
type RecoveryState = Effect.Success<typeof recoveryState>;
type DrillTimeline = Effect.Success<ReturnType<typeof Timeline>>;

export const probe = Effect.fnUntraced(function* probe(
  url: string,
  timeline: DrillTimeline,
  recovery: RecoveryState
) {
  const http = yield* HttpProbe;
  let tick = yield* Clock.monotonicTimeNanos;
  let generation = -1;
  let consecutive = 0;
  let firstSuccessAt = "";
  while (true) {
    const before = yield* Ref.get(recovery);
    const ok = yield* http.check(url);
    yield* timeline.write("http_probe", { ok });
    const after = yield* Ref.get(recovery);
    if (
      before.endpointSeen &&
      after.endpointSeen &&
      before.generation === after.generation &&
      ok
    ) {
      if (generation !== before.generation) {
        ({ generation } = before);
        consecutive = 0;
      }
      if (consecutive === 0) {
        firstSuccessAt = yield* timestamp;
      }
      consecutive += 1;
      if (consecutive === 3) {
        yield* timeline.record("http_sustained_success", {
          consecutiveSamples: 3,
          firstSuccessAt,
        });
        yield* Ref.update(recovery, (state) =>
          state.endpointSeen && state.generation === before.generation
            ? { ...state, recovered: true }
            : state
        );
      }
    } else {
      consecutive = 0;
      yield* Ref.update(recovery, (state) => ({ ...state, recovered: false }));
    }
    const now = yield* Clock.monotonicTimeNanos;
    tick += 1_000_000_000n;
    if (tick < now) {
      tick = now;
    }
    yield* Effect.sleep(Duration.nanos(tick - now));
  }
});

export type DrillArgs = {
  readonly namespace: string;
  readonly selector: string;
  readonly url: string;
  readonly timeout: number;
} & (
  | { readonly mode: "pod" }
  | { readonly mode: "node"; readonly node: string }
);

const checkReplacement = Effect.fnUntraced(function* checkReplacement(
  pod: typeof DrillPod.Type,
  timeline: DrillTimeline
) {
  yield* timeline.record("new_pod_seen", {
    pod: ref(pod),
    sourceAt: pod.metadata.creationTimestamp ?? null,
    uid: pod.metadata.uid,
  });
  const scheduled = condition(pod, "PodScheduled", "True");
  if (scheduled) {
    yield* timeline.record("new_pod_scheduled", {
      node: pod.spec.nodeName ?? null,
      sourceAt: scheduled.lastTransitionTime ?? null,
    });
  }
  const running = (pod.status?.containerStatuses ?? []).map(
    (container) => container.state?.running?.startedAt
  );
  const latest = running.toSorted().at(-1);
  if (
    latest &&
    running.length === pod.spec.containers.length &&
    running.every(Boolean)
  ) {
    yield* timeline.record("new_pod_started", { sourceAt: latest });
  }
  const ready = condition(pod, "Ready", "True");
  if (ready) {
    yield* timeline.record("new_pod_ready", {
      sourceAt: ready.lastTransitionTime ?? null,
    });
  }
  return Boolean(ready);
});

const deleteOptions = (uid: string) =>
  JSON.stringify({
    apiVersion: "v1",
    kind: "DeleteOptions",
    preconditions: { uid },
  });

type Pod = typeof DrillPod.Type;
type ReadSlices = Effect.Effect<
  readonly (typeof EndpointSlice.Type)[] | null,
  DrillError,
  Process
>;

const checkTarget = Effect.fnUntraced(function* checkTarget(
  pods: readonly Pod[],
  slices: ReadSlices
) {
  const [old] = pods;
  if (
    pods.length !== 1 ||
    !old ||
    !condition(old, "Ready", "True") ||
    old.metadata.deletionTimestamp
  ) {
    return yield* new DrillError({
      message: "selector must match exactly one non-terminating Ready pod",
    });
  }
  const oldUid = old.metadata.uid;
  const owner = old.metadata.ownerReferences?.find(
    (entry) => entry.controller
  )?.uid;
  if (!owner) {
    return yield* new DrillError({
      message: "target must be managed by a workload controller",
    });
  }
  const initialSlices = yield* slices;
  const services = initialSlices && endpoints(initialSlices, oldUid);
  if (services?.size === 0) {
    return yield* new DrillError({
      message: "target pod must initially be a Ready EndpointSlice backend",
    });
  }
  return { old, oldUid, owner, services };
});

const readNode = (kubeconfig: string, node: string) =>
  kubectl(kubeconfig, Node, ["get", "node", node, "-o", "json"]);

const checkNode = Effect.fnUntraced(function* checkNode(
  kubeconfig: string,
  old: Pod,
  node: string
) {
  if (old.spec.nodeName !== node) {
    return yield* new DrillError({
      message: "selected pod is not on the target node",
    });
  }
  const initial = yield* readNode(kubeconfig, node);
  if (!condition(initial, "Ready", "True") || lostTaints(initial).length > 0) {
    return yield* new DrillError({
      message: "target node must initially be Ready without failure taints",
    });
  }
  const roles = initial.metadata.labels ?? {};
  if (
    ["control-plane", "master", "etcd"].some(
      (role) => `node-role.kubernetes.io/${role}` in roles
    )
  ) {
    return yield* new DrillError({
      message:
        "node mode is for worker nodes, not the control plane or datastore",
    });
  }
});

const recordNode = Effect.fnUntraced(function* recordNode(
  current: typeof Node.Type,
  timeline: DrillTimeline
) {
  for (const state of ["Unknown", "False"]) {
    const ready = condition(current, "Ready", state);
    if (ready) {
      yield* timeline.record(`node_ready_${state.toLowerCase()}`, {
        sourceAt: ready.lastTransitionTime ?? null,
      });
    }
  }
  for (const taint of lostTaints(current)) {
    yield* timeline.record(`node_noexecute_${taint.key.split("/").at(-1)}`, {
      sourceAt: taint.timeAdded ?? null,
    });
  }
});

const recordDeletion = Effect.fnUntraced(function* recordDeletion(
  previous: Pod | undefined,
  timeline: DrillTimeline
) {
  if (!previous) {
    yield* timeline.record("old_pod_gone");
  } else if (previous.metadata.deletionTimestamp) {
    yield* timeline.record("old_pod_terminating", {
      graceDeadlineAt: previous.metadata.deletionTimestamp,
    });
  }
});

const findReplacement = Effect.fnUntraced(function* findReplacement(
  pods: readonly Pod[],
  oldUid: string,
  owner: string,
  targetNode: string | undefined,
  newUid: string | undefined
) {
  const candidates = pods.filter(
    (pod) =>
      pod.metadata.uid !== oldUid &&
      !pod.metadata.deletionTimestamp &&
      (targetNode === undefined || pod.spec.nodeName !== targetNode) &&
      pod.metadata.ownerReferences?.some(
        (entry) => entry.uid === owner && entry.controller
      )
  );
  const [replacement] = candidates;
  if (
    candidates.length > 1 ||
    (newUid && replacement?.metadata.uid !== newUid)
  ) {
    return yield* new DrillError({
      message:
        "replacement changed or is ambiguous; rerun without a concurrent rollout",
    });
  }
  return replacement;
});

const skippedEndpoint = (timeline: DrillTimeline) =>
  timeline.record("skipped", {
    milestone: "endpoint_ready",
    reason: "forbidden",
  });

const checkEndpoint = Effect.fnUntraced(function* checkEndpoint(
  replacement: Pod | undefined,
  services: ReadonlySet<string> | null,
  slices: ReadSlices,
  timeline: DrillTimeline
) {
  if (!replacement || !(yield* checkReplacement(replacement, timeline))) {
    return { endpointReady: false, services };
  }
  if (services === null) {
    return { endpointReady: true, services };
  }
  const currentSlices = yield* slices;
  if (currentSlices === null) {
    yield* skippedEndpoint(timeline);
    return { endpointReady: true, services: null };
  }
  const backends = endpoints(currentSlices, replacement.metadata.uid);
  const endpointReady = [...services].every((service) => backends.has(service));
  if (endpointReady) {
    yield* timeline.record("endpoint_ready", {
      services: [...services].toSorted(),
    });
  }
  return { endpointReady, services };
});

export const drill = Effect.fnUntraced(function* drill(
  kubeconfig: string,
  args: DrillArgs,
  output: Output = emit
) {
  const selected = list(
    kubeconfig,
    DrillPod,
    "pods",
    "-n",
    args.namespace,
    "-l",
    args.selector
  );
  const slices = list(
    kubeconfig,
    EndpointSlice,
    "endpointslices",
    "-n",
    args.namespace
  ).pipe(Effect.catchTag("Forbidden", () => Effect.succeed(null)));
  const {
    old,
    oldUid,
    owner,
    services: initialServices,
  } = yield* checkTarget(yield* selected, slices);
  if (args.mode === "node") {
    yield* checkNode(kubeconfig, old, args.node);
  }
  const http = yield* HttpProbe;
  if (!(yield* http.check(args.url))) {
    return yield* new DrillError({
      message: "baseline URL must return HTTP 2xx before the drill",
    });
  }

  const timeline = yield* Timeline(output);
  let services: ReadonlySet<string> | null = initialServices;
  if (services === null) {
    yield* skippedEndpoint(timeline);
  }
  const recovery = yield* recoveryState;
  yield* Effect.forkScoped(probe(args.url, timeline, recovery));
  if (args.mode === "pod") {
    yield* timeline.record("delete_requested", { pod: ref(old), uid: oldUid });
    yield* kubectl(
      kubeconfig,
      Schema.Unknown,
      [
        "delete",
        "--raw",
        `/api/v1/namespaces/${args.namespace}/pods/${old.metadata.name}`,
        "-f",
        "-",
      ],
      deleteOptions(oldUid)
    );
    yield* timeline.record("delete_accepted");
  } else {
    yield* timeline.record("armed", {
      node: args.node,
      pod: ref(old),
      uid: oldUid,
    });
    yield* Console.error(
      "Armed: operator may now stop the approved worker node."
    );
  }

  let newUid: string | undefined;
  const targetNode = args.mode === "node" ? args.node : undefined;
  while ((yield* timeline.elapsed) < args.timeout) {
    if (targetNode !== undefined) {
      yield* recordNode(yield* readNode(kubeconfig, targetNode), timeline);
    }
    const current = yield* selected;
    const previous = current.find((pod) => pod.metadata.uid === oldUid);
    yield* recordDeletion(previous, timeline);
    const replacement = yield* findReplacement(
      current,
      oldUid,
      owner,
      targetNode,
      newUid
    );
    newUid = replacement?.metadata.uid;
    const endpoint = yield* checkEndpoint(
      replacement,
      services,
      slices,
      timeline
    );
    const { endpointReady } = endpoint;
    ({ services } = endpoint);
    yield* Ref.update(recovery, (state) =>
      state.endpointSeen === endpointReady
        ? state
        : {
            endpointSeen: endpointReady,
            generation: state.generation + 1,
            recovered: false,
          }
    );
    const deletionObserved =
      !previous || Boolean(previous.metadata.deletionTimestamp);
    const milestones = yield* timeline.hasAll(
      "new_pod_scheduled",
      "new_pod_started",
      "new_pod_ready"
    );
    if (
      endpointReady &&
      deletionObserved &&
      milestones &&
      (yield* Ref.get(recovery)).recovered &&
      (yield* timeline.elapsed) < args.timeout
    ) {
      yield* timeline.record("complete", { oldPodGone: !previous });
      return;
    }
    const remaining = args.timeout - (yield* timeline.elapsed);
    if (remaining > 0) {
      yield* Effect.sleep(Duration.seconds(Math.min(1, remaining)));
    }
  }
  yield* timeline.record("timeout");
  return yield* new DrillError({
    message: "drill timed out; inspect the recorded milestones",
  });
}, Effect.scoped);
