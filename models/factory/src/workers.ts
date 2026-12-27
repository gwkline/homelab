// oxlint-disable max-classes-per-file -- The inventory service shares its typed enrollment error with callers.
import { Context, Effect, Layer, Ref, Schema } from "effect";

import { EpochMs, TaskIdSchema } from "./specs.ts";
import type { WorkerJob } from "./worker-queue.ts";

export const WorkerRuntime = Schema.Literals(["mlx", "cuda", "cpu", "none"]);
export const MemoryType = Schema.Literals([
  "dedicated-vram",
  "unified-memory",
  "host-ram",
]);
export const AcceleratorKind = Schema.Literals([
  "local-mlx",
  "local-cuda",
  "schedulable-gpu",
  "none",
]);
export const WorkerState = Schema.Literals([
  "active",
  "draining",
  "maintenance",
  "disabled",
]);
export const DataClass = Schema.Literals([
  "synthetic",
  "work",
  "family",
  "private-eval",
]);
export const ServingHandoffState = Schema.Literals([
  "none",
  "available",
  "unavailable",
]);
export const DispatchTaskId = Schema.Union([
  TaskIdSchema,
  Schema.Literal("smoke-synthetic"),
]);

const PseudonymousId = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u),
  Schema.isMaxLength(63),
  Schema.makeFilter(
    (id) => !/^(?:[\da-f]{12}|[\da-f]{2}(?:-[\da-f]{2}){5})$/u.test(id)
  )
);
const MemoryGb = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
const PositiveCount = Schema.Natural.check(Schema.isGreaterThan(0));

export const EnrolledWorkerSchema = Schema.Struct({
  acceleratorKind: AcceleratorKind,
  activeJobs: Schema.Natural,
  approved: Schema.Boolean,
  freeMemoryGb: MemoryGb,
  gpuOccupied: Schema.Boolean,
  heartbeatAt: EpochMs,
  hostId: PseudonymousId,
  hostKind: Schema.Literals(["k3s", "standalone"]),
  id: PseudonymousId,
  maxConcurrency: PositiveCount,
  memoryType: MemoryType,
  online: Schema.Boolean,
  permittedDataClasses: Schema.Array(DataClass).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(["synthetic"]))
  ),
  permittedTasks: Schema.Array(DispatchTaskId),
  physicalDeviceId: PseudonymousId,
  provider: Schema.Literal("local"),
  reservedMemoryGb: MemoryGb,
  runtime: WorkerRuntime,
  servingHandoff: ServingHandoffState,
  state: WorkerState,
  totalMemoryGb: MemoryGb,
}).check(
  Schema.makeFilter(
    ({ freeMemoryGb, reservedMemoryGb, totalMemoryGb }) =>
      (freeMemoryGb <= totalMemoryGb && reservedMemoryGb <= totalMemoryGb) ||
      "Free and reserved memory must not exceed total verified memory"
  )
);

export type EnrolledWorker = typeof EnrolledWorkerSchema.Type;
const decodeWorker = Schema.decodeUnknownEffect(EnrolledWorkerSchema);

export const RejectionReasonSchema = Schema.Literals([
  "UNAPPROVED",
  "OFFLINE",
  "STALE_HEARTBEAT",
  "DRAINING",
  "MAINTENANCE",
  "DISABLED",
  "INCOMPATIBLE_BACKEND",
  "UNVERIFIED_MEMORY_TYPE",
  "INSUFFICIENT_FREE_MEMORY",
  "GPU_OCCUPIED",
  "CONCURRENCY_LIMIT",
  "SERVING_HANDOFF_UNAVAILABLE",
  "UNPERMITTED_TASK",
  "UNPERMITTED_DATA_CLASS",
  "EXTERNAL_PROVIDER_FORBIDDEN",
  "DEVICE_LEASED",
]);
export type RejectionReason = typeof RejectionReasonSchema.Type;
export const DispatchEligibilitySchema = Schema.Struct({
  eligible: Schema.Boolean,
  reasons: Schema.Array(RejectionReasonSchema),
});
export type DispatchEligibility = typeof DispatchEligibilitySchema.Type;

export const heartbeatMaxAgeMs = 60_000;
export const heartbeatIsFresh = (
  heartbeatAt: number,
  now: number,
  maxAgeMs: number
) => heartbeatAt <= now && now - heartbeatAt <= maxAgeMs;

export const availableMemoryGb = (worker: EnrolledWorker): number =>
  Math.max(0, worker.freeMemoryGb - worker.reservedMemoryGb);

export const evaluateWorkerEligibility = (
  worker: Omit<EnrolledWorker, "provider"> & { readonly provider: string },
  job: WorkerJob,
  now: number,
  policy: {
    readonly maxHeartbeatAgeMs: number;
    readonly deviceLeased?: boolean;
  }
): DispatchEligibility => {
  const reasons: RejectionReason[] = [];
  const add = (rejected: boolean, reason: RejectionReason) => {
    if (rejected) {
      reasons.push(reason);
    }
  };
  const mlx = job.backend === "mlx";
  const correctAccelerator = mlx
    ? worker.acceleratorKind === "local-mlx"
    : worker.acceleratorKind === "local-cuda" ||
      (worker.hostKind === "k3s" &&
        worker.acceleratorKind === "schedulable-gpu");
  add(!worker.approved, "UNAPPROVED");
  add(!worker.online, "OFFLINE");
  add(
    !heartbeatIsFresh(worker.heartbeatAt, now, policy.maxHeartbeatAgeMs),
    "STALE_HEARTBEAT"
  );
  add(worker.state === "draining", "DRAINING");
  add(worker.state === "maintenance", "MAINTENANCE");
  add(worker.state === "disabled", "DISABLED");
  add(
    worker.runtime !== job.backend || !correctAccelerator,
    "INCOMPATIBLE_BACKEND"
  );
  add(
    worker.memoryType !== (mlx ? "unified-memory" : "dedicated-vram"),
    "UNVERIFIED_MEMORY_TYPE"
  );
  add(
    Math.max(0, worker.freeMemoryGb - worker.reservedMemoryGb) <
      job.minMemoryGb,
    "INSUFFICIENT_FREE_MEMORY"
  );
  add(worker.gpuOccupied, "GPU_OCCUPIED");
  add(worker.activeJobs >= worker.maxConcurrency, "CONCURRENCY_LIMIT");
  add(worker.servingHandoff === "unavailable", "SERVING_HANDOFF_UNAVAILABLE");
  add(!worker.permittedTasks.includes(job.taskId), "UNPERMITTED_TASK");
  add(
    !worker.permittedDataClasses.includes(job.dataClass ?? "synthetic"),
    "UNPERMITTED_DATA_CLASS"
  );
  add(worker.provider !== "local", "EXTERNAL_PROVIDER_FORBIDDEN");
  add(policy.deviceLeased === true, "DEVICE_LEASED");
  return { eligible: reasons.length === 0, reasons };
};

interface FleetHostCapability {
  readonly eligibility: {
    readonly modelJobs: {
      readonly eligible: boolean;
      readonly reasons: readonly string[];
    };
  };
  readonly id: string;
  readonly intent: {
    readonly approvedRoles: readonly string[];
    readonly pinnedExceptions: readonly string[];
    readonly state: string;
    readonly workloadTrustBoundaries: readonly string[];
  } | null;
  readonly observed: {
    readonly gpu: {
      readonly allocatableDevices: number | "unknown";
      readonly installed: boolean | "unknown";
      readonly pluginReady: boolean | "unknown";
    };
    readonly k3s: { readonly role: "server" | "worker" | "none" | "unknown" };
    readonly observedAt: string;
    readonly reachable: boolean | "unknown";
  } | null;
}

type LocalEvidence = Omit<
  typeof EnrolledWorkerSchema.Encoded,
  "heartbeatAt" | "hostId" | "hostKind" | "online" | "provider"
>;

const approvedFleetHost = (
  host: FleetHostCapability,
  schedulable: boolean
): boolean => {
  const { intent, observed } = host;
  const role = observed?.k3s.role;
  const gpu = observed?.gpu;
  const { eligible, reasons } = host.eligibility.modelJobs;
  // Fleet's GPU blockers describe Kubernetes scheduling, not locally verified devices.
  const fleetApproved = schedulable
    ? eligible &&
      gpu?.installed === true &&
      gpu.pluginReady === true &&
      typeof gpu.allocatableDevices === "number" &&
      gpu.allocatableDevices > 0 &&
      (role === "worker" || role === "server")
    : eligible ||
      (reasons.length > 0 &&
        reasons.every(
          (reason) =>
            reason === "MISSING_GPU_PLUGIN" || reason === "NO_ALLOCATABLE_GPU"
        ));
  return (
    fleetApproved &&
    role !== undefined &&
    role !== "unknown" &&
    intent?.state === "enabled" &&
    intent.approvedRoles.includes("model-jobs") &&
    intent.workloadTrustBoundaries.includes("general") &&
    !intent.workloadTrustBoundaries.includes("untrusted")
  );
};

export const adaptFleetHostToWorkerCandidate = (
  host: FleetHostCapability,
  evidence: LocalEvidence
) => {
  const { intent, observed } = host;
  const role = observed?.k3s.role;
  return decodeWorker({
    ...evidence,
    approved:
      evidence.approved &&
      approvedFleetHost(host, evidence.acceleratorKind === "schedulable-gpu"),
    heartbeatAt: observed === null ? 0 : Date.parse(observed.observedAt),
    hostId: host.id,
    hostKind: role === "worker" || role === "server" ? "k3s" : "standalone",
    online: observed?.reachable === true,
    provider: "local",
    servingHandoff:
      intent?.pinnedExceptions.includes("gpu") &&
      evidence.servingHandoff !== "available"
        ? "unavailable"
        : evidence.servingHandoff,
  });
};

const WorkerHeartbeat = EnrolledWorkerSchema.mapFields((fields) => ({
  activeJobs: fields.activeJobs,
  freeMemoryGb: fields.freeMemoryGb,
  gpuOccupied: fields.gpuOccupied,
  heartbeatAt: fields.heartbeatAt,
  online: fields.online,
  servingHandoff: fields.servingHandoff,
}));

// oxlint-disable-next-line unicorn/throw-new-error -- TaggedError is a class factory, not a constructor.
class WorkerInventoryError extends Schema.TaggedError<WorkerInventoryError>()(
  "WorkerInventoryError",
  { message: Schema.String }
) {}

type InventoryError = WorkerInventoryError | Schema.SchemaError;
type WorkerUpdate = Effect.Effect<EnrolledWorker, InventoryError>;

export class WorkerInventory extends Context.Service<
  WorkerInventory,
  {
    readonly getWorker: (
      id: string
    ) => Effect.Effect<EnrolledWorker | undefined>;
    readonly listWorkers: Effect.Effect<readonly EnrolledWorker[]>;
    readonly recordHeartbeat: (
      id: string,
      heartbeat: typeof WorkerHeartbeat.Type
    ) => WorkerUpdate;
    readonly setGpuOccupied: (id: string, occupied: boolean) => WorkerUpdate;
    readonly setWorkerState: (
      id: string,
      state: typeof WorkerState.Type
    ) => WorkerUpdate;
    readonly upsertWorker: (
      input: typeof EnrolledWorkerSchema.Encoded
    ) => WorkerUpdate;
  }
>()("homelab/model-factory/WorkerInventory") {}

export const InMemoryWorkerInventory = Layer.effect(
  WorkerInventory,
  Effect.gen(function* makeInventory() {
    type Inventory = ReadonlyMap<string, EnrolledWorker>;
    const ref = yield* Ref.make<Inventory>(new Map());
    const change = (
      id: string,
      update: (current: EnrolledWorker) => typeof EnrolledWorkerSchema.Encoded
    ) =>
      Ref.modify(ref, (inventory): readonly [WorkerUpdate, Inventory] => {
        const current = inventory.get(id);
        if (current === undefined) {
          return [
            Effect.fail(
              new WorkerInventoryError({
                message: `Worker not enrolled: ${id}`,
              })
            ),
            inventory,
          ] as const;
        }
        const decoded = Schema.decodeResult(EnrolledWorkerSchema)(
          update(current)
        );
        if (decoded._tag === "Failure") {
          return [Effect.fail(decoded.failure), inventory] as const;
        }
        const worker = decoded.success;
        if (worker.heartbeatAt < current.heartbeatAt) {
          return [
            Effect.fail(
              new WorkerInventoryError({
                message: "Worker heartbeat moved backwards",
              })
            ),
            inventory,
          ] as const;
        }
        return [
          Effect.succeed(worker),
          new Map(inventory).set(id, worker),
        ] as const;
      }).pipe(Effect.flatten);

    return WorkerInventory.of({
      getWorker: (id) =>
        Effect.map(Ref.get(ref), (inventory) => inventory.get(id)),
      listWorkers: Effect.map(Ref.get(ref), (inventory) => [
        ...inventory.values(),
      ]),
      recordHeartbeat: (id, heartbeat) =>
        Schema.decodeEffect(WorkerHeartbeat)(heartbeat).pipe(
          Effect.flatMap((telemetry) =>
            change(id, (current) => ({ ...current, ...telemetry }))
          )
        ),
      setGpuOccupied: (id, gpuOccupied) =>
        change(id, (current) => ({ ...current, gpuOccupied })),
      setWorkerState: (id, state) =>
        change(id, (current) => ({ ...current, state })),
      upsertWorker: Effect.fnUntraced(function* upsert(input) {
        const worker = yield* decodeWorker(input);
        return yield* Ref.modify(
          ref,
          (inventory): readonly [WorkerUpdate, Inventory] => {
            const current = inventory.get(worker.id);
            if (
              current !== undefined &&
              (current.physicalDeviceId !== worker.physicalDeviceId ||
                current.hostId !== worker.hostId ||
                current.heartbeatAt > worker.heartbeatAt)
            ) {
              return [
                Effect.fail(
                  new WorkerInventoryError({
                    message:
                      "Worker identity changed or heartbeat moved backwards",
                  })
                ),
                inventory,
              ] as const;
            }
            return [
              Effect.succeed(worker),
              new Map(inventory).set(worker.id, worker),
            ] as const;
          }
        ).pipe(Effect.flatten);
      }),
    });
  })
);

export const compatibilityWorkerFixtures = [
  { backend: "mlx", id: "macbook-m3-36gb", memoryGb: 36 },
  { backend: "cuda", id: "homelab-3060ti-8gb", memoryGb: 8 },
] as const;
