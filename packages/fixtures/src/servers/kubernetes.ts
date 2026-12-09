import { Effect } from "effect";
// The fixture Kubernetes API server: the world's machines and pods
// served over the real list-and-watch wire format, so the console's
// live boundary runs unmodified against it. The api-denied scenario
// answers every request with 403 — the refusal the fold must surface
// as itself, never as silence or an empty list.
import type { HttpServerRequest } from "effect/http";
import { HttpRouter, HttpServerResponse } from "effect/http";

import type { ScenarioName } from "../scenario.ts";
import { scenarioWorld } from "../scenario.ts";
import type { FixtureMachine, FixturePod } from "../types.ts";
import type { Routes } from "./http.ts";
import { quietWatch } from "./http.ts";

// A machine rendered as the API server returns nodes: capacity in
// Kubernetes' string quantities, roles as the labels they really ride.
const nodeJson = (machine: FixtureMachine): unknown => {
  const labels: Record<string, string> = {
    "kubernetes.io/arch": "amd64",
  };
  for (const role of machine.roles) {
    labels[`node-role.kubernetes.io/${role}`] = "";
  }
  return {
    metadata: {
      creationTimestamp: machine.created,
      labels,
      name: machine.name,
    },
    spec: {},
    status: {
      addresses: [
        { address: machine.internalIp, type: "InternalIP" },
        { address: machine.name, type: "Hostname" },
      ],
      capacity: {
        cpu: String(machine.cpuCores),
        memory: `${machine.memoryGiB * 1_048_576}Ki`,
        pods: "110",
      },
      conditions: [
        { status: machine.ready ? "True" : "False", type: "Ready" },
        { status: "False", type: "MemoryPressure" },
        { status: "False", type: "DiskPressure" },
        { status: "False", type: "PIDPressure" },
      ],
      nodeInfo: {
        architecture: "amd64",
        kernelVersion: "6.1.0-18-amd64",
        kubeletVersion: "v1.31.4",
        osImage: "Debian GNU/Linux 12 (bookworm)",
      },
    },
  };
};

// A pod as the API server returns it: the waiting container's reason is
// what the fold reads as the headline, restarts ride containerStatuses.
const podJson = (pod: FixturePod): unknown => ({
  metadata: {
    creationTimestamp: pod.created,
    name: pod.name,
    namespace: pod.namespace,
  },
  spec: { nodeName: pod.nodeName ?? undefined },
  status: {
    containerStatuses: [
      pod.waitingReason === null
        ? { restartCount: pod.restarts, state: { running: {} } }
        : {
            restartCount: pod.restarts,
            state: { waiting: { reason: pod.waitingReason } },
          },
    ],
    phase: pod.phase,
  },
});

const listJson = (items: readonly unknown[]): unknown => ({
  apiVersion: "v1",
  items,
  kind: "List",
  metadata: { resourceVersion: "1" },
});

// One endpoint: the list, or — when the query carries watch — the
// held-open watch connection a real API server keeps silent.
const serveKind =
  (items: () => readonly unknown[], down: boolean) =>
  (
    request: HttpServerRequest.HttpServerRequest
  ): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
    if (down) {
      return Effect.succeed(
        HttpServerResponse.jsonUnsafe(
          { message: "fixture: the api-denied scenario", reason: "Forbidden" },
          { status: 403 }
        )
      );
    }
    const watching = new URL(request.url, "http://fixture").searchParams.has(
      "watch"
    );
    if (watching) {
      return Effect.succeed(
        HttpServerResponse.stream(quietWatch(), {
          contentType: "application/json",
        })
      );
    }
    return Effect.succeed(HttpServerResponse.jsonUnsafe(listJson(items())));
  };

export const kubernetesRoutes = (scenario: ScenarioName): Routes => {
  const { flags, world } = scenarioWorld(scenario);
  return HttpRouter.use(
    Effect.fnUntraced(function* (router) {
      yield* router.add(
        "GET",
        "/api/v1/nodes",
        serveKind(() => world.machines.map(nodeJson), flags.kubernetesDown)
      );
      yield* router.add(
        "GET",
        "/api/v1/pods",
        serveKind(() => world.pods.map(podJson), flags.kubernetesDown)
      );
    })
  );
};
