// The Service kind against a real in-process API server: the decoder's
// boundary, the registration, and the wire events with a bad object skipped.
import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import type { Endpoint } from "@homelab/k8s/endpoint";
import { Effect, Exit, FileSystem, Layer, Logger, Stream } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { assert } from "vitest";

import { decodeService, serviceSpec } from "../src/kinds/service.ts";
import { kindFor, registeredKinds } from "../src/registry.ts";
import { startFakeApi } from "./fake-api.ts";
import { watchWireKind } from "./wire-reconnect.ts";

const serviceJson = (name: string, spec: Record<string, unknown>) => ({
  metadata: {
    creationTimestamp: "2026-11-19T18:24:07Z",
    name,
    namespace: "agents",
  },
  spec,
});

it.effect("a LoadBalancer decodes every domain field honestly", () =>
  Effect.gen(function* () {
    const decoded = yield* decodeService({
      metadata: {
        creationTimestamp: "2026-11-19T18:24:07Z",
        name: "executor-tailnet",
        namespace: "agents",
      },
      spec: {
        clusterIP: "10.43.45.19",
        clusterIPs: ["10.43.45.19"],
        externalIPs: ["203.0.113.10"],
        externalTrafficPolicy: "Local",
        internalTrafficPolicy: "Cluster",
        ipFamilies: ["IPv4"],
        ipFamilyPolicy: "SingleStack",
        ports: [
          {
            name: "https",
            nodePort: 30_443,
            port: 443,
            protocol: "TCP",
            targetPort: "http",
          },
        ],
        selector: { app: "executor" },
        sessionAffinity: "None",
        type: "LoadBalancer",
      },
      // The tailnet operator's assigned hostname and the API's optional companions.
      status: {
        loadBalancer: {
          ingress: [
            {
              hostname: "executor.tailnet.example",
              ip: "100.64.0.7",
              ipMode: "VIP",
            },
          ],
        },
      },
    });
    assert.equal(decoded.name, "executor-tailnet");
    assert.equal(decoded.namespace, "agents");
    assert.equal(decoded.created, "2026-11-19T18:24:07Z");
    assert.equal(decoded.type, "LoadBalancer");
    assert.equal(decoded.clusterIp, "10.43.45.19");
    assert.deepEqual(decoded.clusterIps, ["10.43.45.19"]);
    assert.deepEqual(decoded.externalIps, ["203.0.113.10"]);
    assert.equal(decoded.externalName, null);
    assert.equal(decoded.externalTrafficPolicy, "Local");
    assert.equal(decoded.internalTrafficPolicy, "Cluster");
    assert.deepEqual(decoded.ipFamilies, ["IPv4"]);
    assert.equal(decoded.ipFamilyPolicy, "SingleStack");
    assert.deepEqual(decoded.loadBalancer, [
      {
        hostname: "executor.tailnet.example",
        ip: "100.64.0.7",
        ipMode: "VIP",
      },
    ]);
    assert.deepEqual(decoded.ports, [
      {
        name: "https",
        nodePort: 30_443,
        port: 443,
        protocol: "TCP",
        targetPort: "http",
      },
    ]);
    assert.deepEqual(decoded.selector, { app: "executor" });
    assert.equal(decoded.sessionAffinity, "None");
  })
);

it.effect(
  "omitted fields default, while a headless or ExternalName Service keeps absence",
  () =>
    Effect.gen(function* () {
      const decoded = yield* decodeService(
        serviceJson("console-http", {
          clusterIP: "10.43.134.58",
          // The API defaults a missing protocol to TCP and targetPort to the port.
          ports: [{ port: 3000 }],
          selector: { app: "console" },
        })
      );
      assert.equal(decoded.type, "ClusterIP");
      assert.equal(decoded.sessionAffinity, "None");
      assert.deepEqual(decoded.clusterIps, ["10.43.134.58"]);
      assert.deepEqual(decoded.externalIps, []);
      assert.equal(decoded.externalName, null);
      assert.equal(decoded.externalTrafficPolicy, null);
      assert.equal(decoded.internalTrafficPolicy, null);
      assert.deepEqual(decoded.ipFamilies, []);
      assert.equal(decoded.ipFamilyPolicy, null);
      assert.deepEqual(decoded.loadBalancer, []);
      assert.deepEqual(decoded.ports, [
        {
          name: null,
          nodePort: null,
          port: 3000,
          protocol: "TCP",
          targetPort: 3000,
        },
      ]);
      assert.deepEqual(decoded.selector, { app: "console" });

      // Headless services report the literal "None"; a real reading, not absence.
      const headless = yield* decodeService(
        serviceJson("hermes-headless", {
          clusterIP: "None",
          selector: { app: "hermes" },
        })
      );
      assert.equal(headless.clusterIp, "None");
      assert.deepEqual(headless.clusterIps, ["None"]);
      assert.deepEqual(headless.ports, []);

      // An ExternalName service has no address, selector or ports: each stays
      // absent or empty instead of a VIP a page would try to show.
      const external = yield* decodeService(
        serviceJson("pg-primary-rw", {
          externalName: "db.example.internal",
          type: "ExternalName",
        })
      );
      assert.equal(external.clusterIp, null);
      assert.deepEqual(external.clusterIps, []);
      assert.equal(external.externalName, "db.example.internal");
      assert.deepEqual(external.selector, {});
      assert.deepEqual(external.ports, []);
    })
);

it.effect(
  "an unknown literal, impossible port or non-Service object is a typed issue",
  () =>
    Effect.gen(function* () {
      const badSpecs: readonly Record<string, unknown>[] = [
        { type: "Ingress" },
        { ports: [{ port: 3000, protocol: "tcp" }] },
        { sessionAffinity: "Cookie" },
        { externalTrafficPolicy: "Any" },
        { internalTrafficPolicy: "Any" },
        { ipFamilies: ["IPv5"] },
        { ipFamilyPolicy: "DualStack" },
      ];
      for (const spec of badSpecs) {
        const failure = yield* Effect.flip(
          decodeService(serviceJson("victoriametrics", spec))
        );
        assert.equal(failure._tag, "KubernetesError");
        assert.equal(failure.kind, "decode");
      }
      const unknownMode = yield* Effect.exit(
        decodeService({
          ...serviceJson("executor-tailnet", { type: "LoadBalancer" }),
          status: {
            loadBalancer: { ingress: [{ hostname: "x", ipMode: "Direct" }] },
          },
        })
      );
      assert.isTrue(Exit.isFailure(unknownMode), "an unknown ipMode");

      for (const port of [0, -1, 1.5]) {
        const failure = yield* Effect.flip(
          decodeService(serviceJson("victoriametrics", { ports: [{ port }] }))
        );
        assert.equal(failure.kind, "decode");
      }
      const malformed = yield* Effect.exit(
        decodeService({ metadata: { name: 7 } })
      );
      assert.isTrue(Exit.isFailure(malformed), "a non-Service object");
    })
);

it.effect("the service kind is registered for the generic watch", () =>
  Effect.sync(() => {
    assert.include(registeredKinds(), "services");
    assert.equal(kindFor("services")?.path, "/api/v1/services");
  })
);

const listBody = (items: readonly unknown[], resourceVersion: string): string =>
  JSON.stringify({ metadata: { resourceVersion }, items });

const watchLine = (type: string, object: unknown): string =>
  JSON.stringify({ type, object });

// Not a Service: the watch and the snapshot must skip it and keep going.
const MALFORMED = { metadata: { name: 7 } };

const console = serviceJson("console-http", {
  clusterIP: "10.43.134.58",
  ports: [{ name: "http", port: 3000, targetPort: "http" }],
  selector: { app: "console" },
});
const worker = serviceJson("knowledge-retrieval-http", {
  clusterIP: "10.43.156.12",
  ports: [{ name: "http", port: 3000, targetPort: "http" }],
  selector: { app: "knowledge-retrieval" },
});

it.live(
  "the watch carries add, modify, delete and resync, skipping a bad object",
  () => {
    const warnings: string[] = [];
    const collector = Logger.make(({ message }) => {
      warnings.push(String(message));
    });

    return Effect.gen(function* () {
      const api = yield* startFakeApi();
      // Each attempt is one list then one watch; list bodies sit at even slots.
      api.lists.push(
        { body: listBody([console], "1"), status: 200 },
        { body: listBody([console], "1"), status: 200 },
        { body: listBody([console, worker, MALFORMED], "2"), status: 200 }
      );
      api.watches.push(
        [],
        [
          watchLine("ADDED", worker),
          watchLine("ADDED", MALFORMED),
          watchLine("MODIFIED", console),
          watchLine("DELETED", worker),
        ],
        [],
        []
      );
      const endpoint: Endpoint = {
        base: `http://127.0.0.1:${api.port}`,
        mode: "override",
        staticToken: "",
        tokenFile: null,
      };
      const client = yield* HttpClient.HttpClient;
      const fs = yield* FileSystem.FileSystem;
      const events = yield* Effect.withLogger(
        Stream.runCollect(
          Stream.take(
            Stream.provideService(
              watchWireKind(client, endpoint, serviceSpec),
              FileSystem.FileSystem,
              fs
            ),
            5
          )
        ),
        collector
      );
      const collected = [...events];
      assert.deepEqual(
        collected.map((event) => event.type),
        ["SYNC", "ADDED", "MODIFIED", "DELETED", "SYNC"]
      );
      const resync = collected.at(-1);
      assert.deepEqual(
        resync?.type === "SYNC" ? resync.values.map((value) => value.name) : [],
        ["console-http", "knowledge-retrieval-http"]
      );
      assert.isTrue(
        warnings.some((line) => line.includes("skipping an undecodable object"))
      );
      yield* api.close;
    }).pipe(
      Effect.provide(
        Layer.mergeAll(FetchHttpClient.layer, NodeFileSystem.layer)
      )
    );
  },
  15_000
);
