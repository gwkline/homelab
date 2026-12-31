// The Ingress kind against a real in-process API server: the decoder's
// boundary (a tailnet front door projected into the domain), the
// registration the generic watch reads, and the wire events (add, modify,
// delete, and a fresh SYNC after the watch closes) with a malformed object
// skipped and logged instead of ending the watch.
import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import type { Endpoint } from "@homelab/k8s/endpoint";
import { Effect, Exit, FileSystem, Layer, Logger, Stream } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { assert } from "vitest";

import { decodeIngress, ingressSpec } from "../src/kinds/ingress.ts";
import { kindFor, registeredKinds } from "../src/registry.ts";
import { startFakeApi } from "./fake-api.ts";
import { watchWireKind } from "./wire-reconnect.ts";

// An Ingress as the API sends it: the tailscale operator's class and tag
// annotation, one default backend, one TLS host, and the hostname the
// operator assigned in status.
const ingressJson = (name: string, service: string, port: number) => ({
  metadata: {
    annotations: { "tailscale.com/tags": "tag:k8s-operator" },
    creationTimestamp: "2026-11-19T10:04:00Z",
    name,
    namespace: "agents",
  },
  spec: {
    defaultBackend: { service: { name: service, port: { number: port } } },
    ingressClassName: "tailscale",
    tls: [{ hosts: [name] }],
  },
  status: {
    loadBalancer: { ingress: [{ hostname: `${name}.tailtest.example` }] },
  },
});

it.effect("a full Ingress decodes every domain field honestly", () =>
  Effect.gen(function* () {
    const decoded = yield* decodeIngress({
      metadata: {
        annotations: { "tailscale.com/tags": "tag:k8s-operator, tag:homelab" },
        creationTimestamp: "2026-11-19T10:04:00Z",
        name: "console",
        namespace: "agents",
      },
      spec: {
        defaultBackend: {
          service: { name: "console-http", port: { number: 8788 } },
        },
        ingressClassName: "tailscale",
        tls: [{ hosts: ["console"] }],
      },
      status: {
        loadBalancer: { ingress: [{ hostname: "console.tailtest.example" }] },
      },
    });
    assert.deepEqual(decoded, {
      backends: [
        {
          host: null,
          path: null,
          pathType: null,
          portName: null,
          portNumber: 8788,
          service: "console-http",
        },
      ],
      created: "2026-11-19T10:04:00Z",
      hostname: "console.tailtest.example",
      hosts: ["console"],
      ingressClass: "tailscale",
      name: "console",
      namespace: "agents",
      tags: ["tag:k8s-operator", "tag:homelab"],
    });
  })
);

it.effect(
  "a rules-shaped Ingress flattens paths and a missing status stays null",
  () =>
    Effect.gen(function* () {
      const decoded = yield* decodeIngress({
        metadata: {
          creationTimestamp: "2026-12-01T08:00:00Z",
          name: "knowledge",
          namespace: "agents",
        },
        spec: {
          ingressClassName: "tailscale",
          rules: [
            {
              host: "knowledge",
              http: {
                paths: [
                  {
                    backend: {
                      service: {
                        name: "knowledge-retrieval-http",
                        port: { name: "http" },
                      },
                    },
                    path: "/",
                    pathType: "Prefix",
                  },
                ],
              },
            },
          ],
          tls: [{ hosts: ["knowledge"] }],
        },
      });
      assert.equal(decoded.hostname, null);
      assert.deepEqual(decoded.backends, [
        {
          host: "knowledge",
          path: "/",
          pathType: "Prefix",
          portName: "http",
          portNumber: null,
          service: "knowledge-retrieval-http",
        },
      ]);
      assert.deepEqual(decoded.hosts, ["knowledge"]);
      assert.deepEqual(decoded.tags, []);
    })
);

it.effect("a foreign class or a non-Ingress object is a typed issue", () =>
  Effect.gen(function* () {
    const sample = ingressJson("console", "console-http", 8788);
    const foreign = yield* Effect.exit(
      decodeIngress({
        ...sample,
        spec: { ...sample.spec, ingressClassName: "nginx" },
      })
    );
    assert.isTrue(
      Exit.isFailure(foreign),
      "an Ingress another controller serves"
    );
    const failure = yield* Effect.flip(
      decodeIngress({ metadata: { name: 7 } })
    );
    assert.equal(failure._tag, "KubernetesError");
    assert.equal(failure.kind, "decode");
  })
);

it.effect("the ingress kind is registered for the generic watch", () =>
  Effect.sync(() => {
    assert.include(registeredKinds(), "ingresses");
    assert.equal(
      kindFor("ingresses")?.path,
      "/apis/networking.k8s.io/v1/ingresses"
    );
  })
);

const listBody = (items: readonly unknown[], resourceVersion: string): string =>
  JSON.stringify({ metadata: { resourceVersion }, items });

const watchLine = (type: string, object: unknown): string =>
  JSON.stringify({ type, object });

// Not an Ingress: the watch and the snapshot must skip it and keep going.
const MALFORMED = { metadata: { name: 7 } };

const console = ingressJson("console", "console-http", 8788);
const knowledge = ingressJson("knowledge", "knowledge-retrieval-http", 3000);

it.live(
  "the watch carries add, modify, delete and resync, skipping a bad object",
  () => {
    const warnings: string[] = [];
    const collector = Logger.make(({ message }) => {
      warnings.push(String(message));
    });

    return Effect.gen(function* () {
      const api = yield* startFakeApi();
      // Each attempt is one list then one watch, and the shared helper keys
      // its script by connection index: list bodies sit at even slots and
      // watch groups at odd ones.
      api.lists.push(
        { body: listBody([console], "1"), status: 200 },
        { body: listBody([console], "1"), status: 200 },
        { body: listBody([console, knowledge, MALFORMED], "2"), status: 200 }
      );
      api.watches.push(
        [],
        [
          watchLine("ADDED", knowledge),
          watchLine("ADDED", MALFORMED),
          watchLine("MODIFIED", console),
          watchLine("DELETED", knowledge),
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
              watchWireKind(client, endpoint, ingressSpec),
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
        ["console", "knowledge"]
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
