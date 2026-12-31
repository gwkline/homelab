import { createServer } from "node:http";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Exit, Layer, Logger, Stream } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { assert } from "vitest";

import type { Endpoint } from "../src/endpoint.ts";
import { decodeNode, nodeKind } from "../src/kinds/node.ts";
import { watchWireKind } from "./wire-reconnect.ts";

// The registered node's system information, in the fleet's real versions.
const NODE_INFO = {
  architecture: "amd64",
  containerRuntimeVersion: "containerd://2.1.5-k3s1",
  kernelVersion: "6.8.0-49-generic",
  kubeProxyVersion: "v1.36.4+k3s1",
  kubeletVersion: "v1.36.4+k3s1",
  operatingSystem: "linux",
  osImage: "Ubuntu 24.04.1 LTS",
} as const;

const serverApi = {
  metadata: { creationTimestamp: "2026-11-01T09:00:00Z", name: "server" },
  spec: { taints: [], unschedulable: false },
  status: {
    addresses: [
      { address: "10.0.0.10", type: "InternalIP" },
      { address: "server", type: "Hostname" },
    ],
    allocatable: { cpu: "30", memory: "62464Mi", pods: "110" },
    capacity: { cpu: "32", memory: "65536Mi", pods: "110" },
    conditions: [
      {
        lastHeartbeatTime: "2026-12-08T23:58:41Z",
        lastTransitionTime: "2026-11-01T09:00:12Z",
        message: "kubelet is posting ready status",
        reason: "KubeletReady",
        status: "True",
        type: "Ready",
      },
      // A condition written without a reason or message: the domain
      // carries the absence as null, never as an empty string.
      { status: "False", type: "MemoryPressure" },
    ],
    nodeInfo: NODE_INFO,
  },
} as const;

const nodeApi = (name: string, internalIp: string): unknown => ({
  metadata: { creationTimestamp: "2026-11-01T09:00:00Z", name },
  spec: {},
  status: {
    addresses: [{ address: internalIp, type: "InternalIP" }],
    capacity: { cpu: "16", memory: "32768Mi", pods: "110" },
    conditions: [{ status: "True", type: "Ready" }],
    nodeInfo: NODE_INFO,
  },
});

it.effect("a full node round-trips every domain field", () =>
  Effect.gen(function* () {
    const node = yield* decodeNode(serverApi);
    assert.equal(node.name, "server");
    assert.equal(node.created, "2026-11-01T09:00:00Z");
    assert.deepEqual(node.addresses, serverApi.status.addresses);
    assert.deepEqual(node.allocatable, serverApi.status.allocatable);
    assert.deepEqual(node.capacity, serverApi.status.capacity);
    assert.deepEqual(node.versions, NODE_INFO);
    assert.deepEqual(node.conditions, [
      {
        lastHeartbeatTime: "2026-12-08T23:58:41Z",
        lastTransitionTime: "2026-11-01T09:00:12Z",
        message: "kubelet is posting ready status",
        reason: "KubeletReady",
        status: "True",
        type: "Ready",
      },
      {
        lastHeartbeatTime: null,
        lastTransitionTime: null,
        message: null,
        reason: null,
        status: "False",
        type: "MemoryPressure",
      },
    ]);
    assert.deepEqual(node.taints, []);
    assert.isFalse(node.unschedulable);
  })
);

it.effect("a stripped node decodes to empty readings, not invented ones", () =>
  Effect.gen(function* () {
    const node = yield* decodeNode({
      metadata: { creationTimestamp: "2026-11-01T09:00:00Z", name: "agent-1" },
      spec: {},
      status: { nodeInfo: NODE_INFO },
    });
    assert.deepEqual(node.addresses, []);
    assert.deepEqual(node.allocatable, {});
    assert.deepEqual(node.capacity, {});
    assert.deepEqual(node.conditions, []);
    assert.deepEqual(node.taints, []);
    assert.isFalse(node.unschedulable);
  })
);

it.effect("an enumerated value outside the API's sets is an issue", () =>
  Effect.gen(function* () {
    const withStatus = (patch: Readonly<Record<string, unknown>>) => ({
      ...serverApi,
      status: { ...serverApi.status, ...patch },
    });
    const invalid: readonly unknown[] = [
      withStatus({
        conditions: [{ status: "True", type: "SchedulingDisabled" }],
      }),
      withStatus({ conditions: [{ status: "True ", type: "Ready" }] }),
      {
        ...serverApi,
        spec: { taints: [{ effect: "NoExecuteNow", key: "x" }] },
      },
      withStatus({ addresses: [{ address: "x", type: "ExternalName" }] }),
      withStatus({ nodeInfo: { ...NODE_INFO, architecture: "x86_64" } }),
      withStatus({ nodeInfo: { ...NODE_INFO, operatingSystem: "darwin" } }),
    ];
    for (const sample of invalid) {
      const exit = yield* Effect.exit(decodeNode(sample));
      assert.isTrue(Exit.isFailure(exit));
    }
  })
);

it.effect("a malformed node fails in the typed error channel", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(decodeNode({ metadata: 4 }));
    assert.equal(error._tag, "KubernetesError");
    assert.equal(error.kind, "decode");
  })
);

// The scripted API the watch drives: answers consumed in order, last repeating.
interface Script {
  readonly lists: readonly { readonly body: string; readonly status: number }[];
  readonly watches: readonly (readonly string[])[];
}

const startApi = (script: Script) =>
  Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<{ close: Effect.Effect<void>; endpoint: Endpoint }>(
          (resolve, reject) => {
            let listIndex = 0;
            let watchIndex = 0;
            const server = createServer((request, response) => {
              const url = request.url ?? "";
              if (!url.includes("watch=true")) {
                const list =
                  script.lists[Math.min(listIndex, script.lists.length - 1)];
                listIndex += 1;
                if (list === undefined) {
                  response.writeHead(500).end("{}");
                  return;
                }
                response.writeHead(list.status, {
                  "content-type": "application/json",
                });
                response.end(list.body);
                return;
              }
              const lines =
                script.watches[
                  Math.min(watchIndex, script.watches.length - 1)
                ] ?? [];
              watchIndex += 1;
              response.writeHead(200, { "content-type": "application/json" });
              for (const line of lines) {
                response.write(`${line}\n`);
              }
              response.end();
            });
            server.once("error", reject);
            server.listen(0, "127.0.0.1", () => {
              const address = server.address();
              const port =
                typeof address === "object" && address !== null
                  ? address.port
                  : 0;
              resolve({
                close: Effect.promise(
                  () => new Promise<void>((done) => server.close(() => done()))
                ),
                endpoint: {
                  base: `http://127.0.0.1:${port}`,
                  mode: "override",
                  staticToken: "",
                  tokenFile: null,
                },
              });
            });
          }
        )
    ),
    (api) => api.close
  );

const listBody = (items: readonly unknown[], resourceVersion: string): string =>
  JSON.stringify({ items, metadata: { resourceVersion } });

const watchLine = (type: string, object: unknown): string =>
  JSON.stringify({ object, type });
const DELIVERED = watchLine("MODIFIED", nodeApi("server", "10.0.0.10"));
const EXPIRED = watchLine("ERROR", { code: 410, message: "gone" });
const collect = (endpoint: Endpoint, take: number) =>
  Effect.flatMap(HttpClient.HttpClient, (client) =>
    Stream.runCollect(
      Stream.take(watchWireKind(client, endpoint, nodeKind), take)
    )
  ).pipe(
    Effect.provide(Layer.mergeAll(NodeFileSystem.layer, FetchHttpClient.layer))
  );

it.live(
  "the watch delivers add, modify and delete, skipping a bad object",
  () => {
    const messages: string[] = [];
    const capture = Logger.make((options) => {
      messages.push(String(options.message));
    });
    return Effect.gen(function* () {
      const api = yield* startApi({
        lists: [
          {
            body: listBody([nodeApi("server", "10.0.0.10")], "1"),
            status: 200,
          },
        ],
        watches: [
          [
            watchLine("ADDED", nodeApi("agent-1", "10.0.0.11")),
            watchLine("ADDED", { nonsense: true }),
            watchLine("MODIFIED", nodeApi("agent-1", "10.0.0.11")),
            watchLine("DELETED", nodeApi("agent-1", "10.0.0.11")),
          ],
        ],
      });
      const events = [...(yield* collect(api.endpoint, 4))];
      assert.deepEqual(
        events.map((event) => event.type),
        ["SYNC", "ADDED", "MODIFIED", "DELETED"]
      );
      const names = events.map((event) =>
        event.type === "SYNC"
          ? event.values.map((node) => node.name).join(",")
          : event.value.name
      );
      assert.deepEqual(names, ["server", "agent-1", "agent-1", "agent-1"]);
      assert.isTrue(
        messages.some((message) =>
          message.includes("skipping an undecodable object")
        ),
        "the malformed object is logged"
      );
    }).pipe(Effect.provide(Logger.layer([capture])));
  }
);

it.live("an expired watch re-lists into a fresh snapshot", () =>
  Effect.gen(function* () {
    const api = yield* startApi({
      lists: [
        { body: listBody([nodeApi("server", "10.0.0.10")], "1"), status: 200 },
        {
          body: listBody(
            [nodeApi("server", "10.0.0.10"), nodeApi("agent-1", "10.0.0.11")],
            "2"
          ),
          status: 200,
        },
      ],
      watches: [[DELIVERED, EXPIRED], [DELIVERED]],
    });
    const [first, , second] = [...(yield* collect(api.endpoint, 3))];
    assert.isTrue(first?.type === "SYNC" && second?.type === "SYNC");
    if (first?.type === "SYNC" && second?.type === "SYNC") {
      assert.deepEqual(
        first.values.map((node) => node.name),
        ["server"]
      );
      assert.deepEqual(
        second.values.map((node) => node.name),
        ["server", "agent-1"]
      );
    }
  })
);
