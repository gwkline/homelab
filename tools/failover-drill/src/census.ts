import { Process } from "@homelab/process";
import { Data, Effect, Schema } from "effect";

import { DrillError, invalidDataMessage } from "./errors.ts";

export class Forbidden extends Data.TaggedError("Forbidden")<{
  readonly message: string;
}> {}

export const nodeTaints = new Set([
  "node.kubernetes.io/not-ready",
  "node.kubernetes.io/unreachable",
]);

const {
  Array: array,
  optionalKey: optional,
  String: string,
  Struct: struct,
} = Schema;
const strings = Schema.Record(string, string);
const Metadata = struct({
  annotations: optional(strings),
  labels: optional(strings),
  name: string,
  namespace: optional(string),
});
const withRest = <const Fields extends Schema.Struct.Fields>(fields: Fields) =>
  Schema.StructWithRest(struct(fields), [
    Schema.Record(string, Schema.Unknown),
  ]);
const Condition = withRest({
  lastTransitionTime: optional(string),
  status: string,
  type: string,
});
const conditions = optional(array(Condition));
const Taint = struct({
  effect: string,
  key: string,
  timeAdded: optional(string),
});

export const Node = struct({
  metadata: Metadata,
  spec: struct({
    taints: optional(array(Taint)),
    unschedulable: optional(Schema.Boolean),
  }),
  status: optional(struct({ allocatable: optional(strings), conditions })),
});

const PodSpec = {
  nodeName: optional(string),
};
const Container = struct({
  image: string,
  imagePullPolicy: string,
  name: string,
});
const Toleration = withRest({
  effect: optional(string),
  key: optional(string),
  operator: optional(string),
  tolerationSeconds: optional(Schema.Int),
  value: optional(string),
});
const CensusPod = struct({
  metadata: Metadata,
  spec: struct({
    ...PodSpec,
    containers: array(Container),
    initContainers: optional(array(Container)),
    tolerations: optional(array(Toleration)),
  }),
  status: optional(struct({ phase: optional(string) })),
});

export const DrillPod = struct({
  metadata: struct({
    ...Metadata.fields,
    creationTimestamp: optional(string),
    deletionTimestamp: optional(string),
    ownerReferences: optional(
      array(struct({ controller: optional(Schema.Boolean), uid: string }))
    ),
    uid: string,
  }),
  spec: struct({ ...PodSpec, containers: array(struct({ name: string })) }),
  status: optional(
    struct({
      conditions,
      containerStatuses: optional(
        array(
          struct({
            state: optional(
              struct({
                running: optional(struct({ startedAt: optional(string) })),
              })
            ),
          })
        )
      ),
    })
  ),
});

const Lease = struct({
  metadata: Metadata,
  spec: struct({ renewTime: optional(string) }),
});
const Workload = struct({
  kind: string,
  metadata: Metadata,
  spec: struct({ replicas: Schema.Int }),
  status: optional(struct({ readyReplicas: optional(Schema.Int) })),
});
const Budget = struct({
  metadata: Metadata,
  spec: struct({
    maxUnavailable: optional(Schema.Union([string, Schema.Int])),
    minAvailable: optional(Schema.Union([string, Schema.Int])),
  }),
  status: optional(struct({ disruptionsAllowed: optional(Schema.Int) })),
});
const StorageClass = struct({
  metadata: Metadata,
  provisioner: string,
  volumeBindingMode: optional(string),
});
const storage = {
  accessModes: array(string),
  storageClassName: optional(string),
};
const Claim = struct({
  metadata: Metadata,
  spec: struct({ ...storage, volumeName: optional(string) }),
});
const Volume = struct({
  metadata: Metadata,
  spec: struct({ ...storage, nodeAffinity: optional(Schema.Unknown) }),
});

const apiUnreachable =
  /(?:unable to connect to the server|the connection to the server [^\r\n]+ was refused|connection (?:refused|reset)|no route to host|no such host|i\/o timeout|context deadline exceeded|tls handshake timeout|client\.timeout exceeded)/iu;

export const kubectl = Effect.fnUntraced(function* kubectl<A, I>(
  kubeconfig: string,
  schema: Schema.Codec<A, I>,
  args: readonly [string, ...string[]],
  stdin?: string
) {
  const process = yield* Process;
  const message = `kubectl ${args[0]} failed; check cluster connectivity, context and permissions`;
  const result = yield* process
    .run({
      args: ["--kubeconfig", kubeconfig, "--request-timeout=5s", ...args],
      command: "kubectl",
      timeoutMs: 8000,
      ...(stdin === undefined ? {} : { stdin }),
    })
    .pipe(
      Effect.mapError(({ kind }) =>
        kind === "timeout"
          ? new DrillError({ kind: "api-unreachable", message })
          : new DrillError({
              message:
                kind === "spawn"
                  ? "cannot start kubectl; check that it is installed and on PATH"
                  : message,
            })
      )
    );
  if (result.exitCode !== 0) {
    if (result.stderr.includes("Error from server (Forbidden):")) {
      return yield* new Forbidden({ message });
    }
    if (apiUnreachable.test(result.stderr)) {
      return yield* new DrillError({ kind: "api-unreachable", message });
    }
    return yield* new DrillError({ message });
  }
  return yield* Schema.decodeEffect(Schema.fromJsonString(schema))(
    result.stdout
  ).pipe(
    Effect.mapError(() => new DrillError({ message: invalidDataMessage }))
  );
});

export const list = <A, I>(
  kubeconfig: string,
  schema: Schema.Codec<A, I>,
  ...args: readonly string[]
) =>
  kubectl(kubeconfig, struct({ items: array(schema) }), [
    "get",
    ...args,
    "-o",
    "json",
  ]).pipe(Effect.map(({ items }) => items));

export const ref = ({
  metadata,
}: {
  readonly metadata: typeof Metadata.Type;
}) => ({
  name: metadata.name,
  namespace: metadata.namespace ?? null,
});

export const condition = (
  obj: {
    readonly status?: {
      readonly conditions?: readonly (typeof Condition.Type)[];
    };
  },
  type: string,
  status: string
) =>
  obj.status?.conditions?.find((c) => c.type === type && c.status === status);

const compare = (a: string, b: string) => (a < b ? -1 : Number(a > b));

export const census = Effect.fnUntraced(function* census(kubeconfig: string) {
  const skipped: { resource: string; reason: "forbidden" }[] = [];
  const optionalList = <A, I>(
    schema: Schema.Codec<A, I>,
    resource: string,
    ...flags: readonly string[]
  ) =>
    list(kubeconfig, schema, resource, ...flags).pipe(
      Effect.catchTag("Forbidden", () =>
        Effect.sync(() => {
          skipped.push({ reason: "forbidden", resource });
          return [];
        })
      )
    );

  const leases = new Map(
    (yield* optionalList(Lease, "leases", "-n", "kube-node-lease")).map(
      (lease) => [lease.metadata.name, lease.spec.renewTime]
    )
  );
  const nodes = (yield* list(kubeconfig, Node, "nodes")).map((node) => ({
    ...ref(node),
    allocatable: node.status?.allocatable ?? null,
    leaseRenewTime: leases.get(node.metadata.name) ?? null,
    ready:
      condition(node, "Ready", "True") ??
      condition(node, "Ready", "False") ??
      condition(node, "Ready", "Unknown") ??
      null,
    roles: Object.keys(node.metadata.labels ?? {})
      .filter((key) => key.startsWith("node-role.kubernetes.io/"))
      .toSorted(),
    taints: node.spec.taints ?? [],
    unschedulable: node.spec.unschedulable ?? false,
  }));
  const workloads = (yield* list(
    kubeconfig,
    Workload,
    "deployments,statefulsets",
    "-A"
  )).map((workload) => ({
    ...ref(workload),
    kind: workload.kind,
    readyReplicas: workload.status?.readyReplicas ?? 0,
    replicas: workload.spec.replicas,
  }));
  const pods = (yield* list(kubeconfig, CensusPod, "pods", "-A"))
    .map((pod) => ({
      ...ref(pod),
      containers: [...(pod.spec.initContainers ?? []), ...pod.spec.containers],
      node: pod.spec.nodeName ?? null,
      nodeNoExecuteTolerations: (pod.spec.tolerations ?? []).filter(
        ({ effect, key, operator }) =>
          (!effect || effect === "NoExecute") &&
          (key ? nodeTaints.has(key) : operator === "Exists")
      ),
      phase: pod.status?.phase ?? null,
    }))
    .toSorted(
      (a, b) =>
        compare(a.node ?? "", b.node ?? "") ||
        compare(a.namespace ?? "", b.namespace ?? "") ||
        compare(a.name, b.name)
    );
  const pdbs = (yield* list(
    kubeconfig,
    Budget,
    "poddisruptionbudgets",
    "-A"
  )).map((budget) => ({
    ...ref(budget),
    ...budget.spec,
    disruptionsAllowed: budget.status?.disruptionsAllowed ?? null,
  }));
  const storageClasses = (yield* optionalList(
    StorageClass,
    "storageclasses"
  )).map((storageClass) => ({
    ...ref(storageClass),
    default:
      storageClass.metadata.annotations?.[
        "storageclass.kubernetes.io/is-default-class"
      ] === "true",
    provisioner: storageClass.provisioner,
    volumeBindingMode: storageClass.volumeBindingMode ?? null,
  }));
  const pvcs = (yield* list(
    kubeconfig,
    Claim,
    "persistentvolumeclaims",
    "-A"
  )).map((claim) => ({
    ...ref(claim),
    accessModes: claim.spec.accessModes,
    storageClassName: claim.spec.storageClassName ?? null,
    volumeName: claim.spec.volumeName ?? null,
  }));
  const pvs = (yield* list(kubeconfig, Volume, "persistentvolumes")).map(
    (volume) => ({
      ...ref(volume),
      accessModes: volume.spec.accessModes,
      nodeAffinity: volume.spec.nodeAffinity ?? null,
      storageClassName: volume.spec.storageClassName ?? null,
    })
  );
  return { nodes, pdbs, pods, pvcs, pvs, skipped, storageClasses, workloads };
});
