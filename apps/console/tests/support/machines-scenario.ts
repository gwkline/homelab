// The scenario-backed fake machines client: the fixture world's data
// served through the production projection chain — the fixture kind's
// node object, decoded by the k8s boundary, projected by the fold's
// own mapper — so a page test renders exactly what the live fold
// would. Test support, not shipped code.
import type {
  FleetSnapshotResponse,
  MachineLoad,
  MachineUsage,
  MachinesWatch,
  PodsWatch,
  WatchStatus,
} from "@homelab/api/machines";
import type { Machine } from "@homelab/domain/machine";
import { nodeObject } from "@homelab/fixtures/kinds/node";
import { scenarioWorld } from "@homelab/fixtures/scenario";
import type { ScenarioName } from "@homelab/fixtures/scenario";
import type { FixtureMachine } from "@homelab/fixtures/types";
import { decodeNodeJson, machineFromNodeJson } from "@homelab/k8s/decode";
import type { KubernetesError } from "@homelab/k8s/errors";
import { Effect, Stream } from "effect";
import { RpcClientError } from "effect/rpc/RpcClientError";
import { SocketCloseError } from "effect/socket/Socket";

import type { MachinesClient } from "../../web/src/client.ts";

// The watch envelope a chosen scenario serves: the machines through
// the production projection (fixture machine -> the kind's node
// object -> the boundary's decode -> the fold's machine — no
// parallel mapper to drift), honest usage (absent until the fixture
// world carries per-machine readings, never zeroes), and the status
// the scenario's flags name.
interface MachineScenarioOptions {
  // The snapshot and feed handlers crash, as a server defect would.
  readonly crashed?: boolean;
  // The socket closes after the first value, so the feed starts reconnecting.
  readonly dropped?: boolean;
  readonly fleet?: FleetSnapshotResponse;
  readonly load?: MachineLoad;
  readonly machineOverrides?: Readonly<Record<string, Partial<Machine>>>;
  readonly pods?: PodsWatch;
  readonly status?: WatchStatus;
  readonly usage?: readonly MachineUsage[];
  readonly usageLastUpdatedAt?: string | null;
  readonly usageTrend?: MachinesWatch["usageTrend"];
  readonly usageUnavailable?: boolean;
}

const socketClosed = Stream.fail(
  new RpcClientError({ reason: new SocketCloseError({ code: 1006 }) })
);

const watchOf = (
  scenario: ScenarioName,
  options: MachineScenarioOptions
): Effect.Effect<MachinesWatch, KubernetesError> =>
  Effect.gen(function* () {
    const { flags, world } = scenarioWorld(scenario);
    const projectedMachines = yield* Effect.forEach(
      world.machines,
      (fixture: FixtureMachine) =>
        Effect.map(decodeNodeJson(nodeObject(fixture)), machineFromNodeJson),
      { discard: false }
    );
    const machines = projectedMachines.map((machine) => ({
      ...machine,
      ...options.machineOverrides?.[machine.name],
    }));
    return {
      lastUpdatedAt: "2026-12-08T10:00:00Z",
      machines,
      since: null,
      status: flags.kubernetesDown ? "permission-denied" : "live",
      usage: options.usage ?? [],
      usageIssues: [],
      usageLastUpdatedAt: options.usageLastUpdatedAt ?? null,
      // A deterministic capacity-weighted trend gives the Overview
      // fixture a real sparkline; a test can still request no samples.
      usageTrend: options.usageTrend ?? {
        cpu: [
          { at: 1_797_000_000_000, value: 24 },
          { at: 1_797_000_300_000, value: 27 },
          { at: 1_797_000_600_000, value: 25 },
          { at: 1_797_000_900_000, value: 29 },
        ],
        cpuStale: false,
        memory: [
          { at: 1_797_000_000_000, value: 48 },
          { at: 1_797_000_300_000, value: 47 },
          { at: 1_797_000_600_000, value: 49 },
          { at: 1_797_000_900_000, value: 51 },
        ],
        memoryStale: false,
      },
      usageUnavailable: options.usageUnavailable ?? true,
    };
  });

// The fake client the harness provides: each RPC tag answered from
// the scenario, through the same call shape UiRpc uses. The envelope
// is built inside the Effect the test yields.
export const machinesClientOf = (
  scenario: ScenarioName,
  options: MachineScenarioOptions = {}
): Effect.Effect<MachinesClient["Service"], KubernetesError> =>
  Effect.gen(function* () {
    const watch = yield* watchOf(scenario, options);
    const pods: PodsWatch = options.pods ?? {
      lastUpdatedAt: null,
      pods: [],
      since: null,
      status: "live",
    };
    // The RPC client's methods are generic over queueing and discard
    // options a page never asks this fake for; a hand-written fake
    // cannot match that conditional signature without one reasoned,
    // marked cast at the adapter edge.
    // slop: the fake serves the plain call shape pages use
    return {
      GetMachineFleetSnapshot: () =>
        options.crashed
          ? Effect.die("handler crashed")
          : Effect.succeed(
              options.fleet ?? {
                checkedAt: watch.lastUpdatedAt,
                message: null,
                snapshot: null,
                status: "unconfigured",
              }
            ),
      GetMachineLoad: () =>
        Effect.succeed(
          options.load ?? {
            cpu: { _tag: "no-samples" },
            cpuHistory: { _tag: "no-samples" },
            disk: { _tag: "no-samples" },
            diskHistory: { _tag: "no-samples" },
            memory: { _tag: "no-samples" },
            memoryHistory: { _tag: "no-samples" },
          }
        ),
      WatchMachines: () =>
        options.crashed
          ? Stream.die("handler crashed")
          : Stream.succeed({
              ...watch,
              status: options.status ?? watch.status,
            }).pipe(
              Stream.concat(options.dropped ? socketClosed : Stream.empty)
            ),
      WatchMachinePods: () => Stream.succeed(pods),
    } as unknown as MachinesClient["Service"];
  });
