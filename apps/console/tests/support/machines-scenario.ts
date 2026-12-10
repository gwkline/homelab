// The scenario-backed fake machines client: the fixture world's data
// served through the production projection chain — the fixture kind's
// node object, decoded by the k8s boundary, projected by the fold's
// own mapper — so a page test renders exactly what the live fold
// would. Test support, not shipped code.
import type { MachinesWatch, PodsWatch } from "@homelab/api/machines";
import type { Machine } from "@homelab/domain/machine";
import { nodeObject } from "@homelab/fixtures/kinds/node";
import { scenarioWorld } from "@homelab/fixtures/scenario";
import type { ScenarioName } from "@homelab/fixtures/scenario";
import type { FixtureMachine } from "@homelab/fixtures/types";
import { decodeNodeJson, machineFromNodeJson } from "@homelab/k8s/decode";
import { Effect, Stream } from "effect";

import type { MachinesClient } from "../../web/src/client.ts";

// The production projection applied to the fixture kind's node
// object: fixture machine -> API node object -> the boundary's decode
// -> the fold's machine. No parallel mapper to drift.
const machineOfFixture = (fixture: FixtureMachine): Machine => {
  const decoded = Effect.runSync(decodeNodeJson(nodeObject(fixture)));
  return machineFromNodeJson(decoded);
};

// The watch envelope a chosen scenario serves: the machines through
// the production projection, honest usage (absent until the fixture
// world carries per-machine readings, never zeroes), and the status
// the scenario's flags name.
const watchOf = (scenario: ScenarioName): MachinesWatch => {
  const { flags, world } = scenarioWorld(scenario);
  const machines = world.machines.map(machineOfFixture);
  return {
    lastUpdatedAt: "2026-12-08T10:00:00Z",
    machines,
    since: null,
    status: flags.kubernetesDown ? "permission-denied" : "live",
    usage: [],
    usageIssues: [],
    usageUnavailable: true,
  };
};

// The fake client the harness provides: each RPC tag answered from
// the scenario, through the same call shape UiRpc uses.
export const machinesClientOf = (
  scenario: ScenarioName
): MachinesClient["Service"] => {
  const watch = watchOf(scenario);
  const pods: PodsWatch = {
    lastUpdatedAt: null,
    pods: [],
    since: null,
    status: "live",
  };
  return {
    GetMachineLoad: () => Effect.succeed({ _tag: "unavailable" }),
    WatchMachines: () => Stream.succeed(watch),
    WatchMachinePods: () => Stream.succeed(pods),
  } as MachinesClient["Service"];
};
