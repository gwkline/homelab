// The NetworkPolicy kind against a real in-process API server: the decoder's
// boundary (a tailnet front door and an egress allowlist projected into the
// domain), the registration the generic watch reads, and the wire events (add,
// modify, delete, and a fresh SYNC after the watch closes) with a malformed
// object skipped and logged instead of ending the watch.
import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import type { Endpoint } from "@homelab/k8s/endpoint";
import { Effect, Exit, FileSystem, Layer, Logger, Stream } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { assert } from "vitest";

import {
  decodeNetworkPolicy,
  networkPolicySpec,
} from "../src/kinds/networkpolicy.ts";
import { kindFor, registeredKinds } from "../src/registry.ts";
import { watchKind } from "../src/watch-kind.ts";
import { startFakeApi } from "./fake-api.ts";

// A NetworkPolicy as the API sends it: the panel's ingress front door, with
// one namespace-and-pod peer on the tailnet port and two same-namespace peers.
const panelPolicy = (name: string, namespace: string) => ({
  metadata: {
    creationTimestamp: "2026-12-01T10:04:00Z",
    name,
    namespace,
  },
  spec: {
    ingress: [
      {
        from: [
          {
            namespaceSelector: {
              matchLabels: { "kubernetes.io/metadata.name": "tailscale" },
            },
            podSelector: {
              matchLabels: {
                "tailscale.com/parent-resource": "panel",
                "tailscale.com/parent-resource-ns": "agents",
                "tailscale.com/parent-resource-type": "ingress",
              },
            },
          },
        ],
        ports: [{ port: 3001, protocol: "TCP" }],
      },
      {
        from: [
          { podSelector: { matchLabels: { app: "factory-stats-snapshot" } } },
        ],
        ports: [{ port: 3000, protocol: "TCP" }],
      },
    ],
    podSelector: { matchLabels: { app: "panel" } },
    policyTypes: ["Ingress"],
  },
});

it.effect("a full NetworkPolicy decodes every domain field honestly", () =>
  Effect.gen(function* () {
    const decoded = yield* decodeNetworkPolicy(
      panelPolicy("allow-tailscale-to-panel", "agents")
    );
    assert.deepEqual(decoded, {
      created: "2026-12-01T10:04:00Z",
      egress: [],
      ingress: [
        {
          from: [
            {
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": "tailscale" },
              },
              podSelector: {
                matchLabels: {
                  "tailscale.com/parent-resource": "panel",
                  "tailscale.com/parent-resource-ns": "agents",
                  "tailscale.com/parent-resource-type": "ingress",
                },
              },
            },
          ],
          ports: [{ port: 3001, protocol: "TCP" }],
        },
        {
          from: [
            {
              podSelector: { matchLabels: { app: "factory-stats-snapshot" } },
            },
          ],
          ports: [{ port: 3000, protocol: "TCP" }],
        },
      ],
      name: "allow-tailscale-to-panel",
      namespace: "agents",
      podSelector: { matchLabels: { app: "panel" } },
      policyTypes: ["Ingress"],
    });
  })
);

it.effect(
  "an egress policy keeps its CIDR exceptions and absent ports stay absent",
  () =>
    Effect.gen(function* () {
      const decoded = yield* decodeNetworkPolicy({
        metadata: {
          creationTimestamp: "2026-11-19T18:24:07Z",
          name: "hermes-egress",
          namespace: "agents",
        },
        spec: {
          egress: [
            {
              to: [
                {
                  ipBlock: {
                    cidr: "0.0.0.0/0",
                    except: ["10.0.0.0/8", "100.64.0.0/10"],
                  },
                },
              ],
            },
          ],
          podSelector: { matchLabels: { app: "hermes" } },
          policyTypes: ["Egress"],
        },
      });
      const [rule] = decoded.egress;
      const [peer] = rule?.to ?? [];
      assert.deepEqual(peer?.ipBlock, {
        cidr: "0.0.0.0/0",
        except: ["10.0.0.0/8", "100.64.0.0/10"],
      });
      assert.isDefined(rule);
      assert.isFalse("ports" in rule);
      assert.deepEqual(decoded.ingress, []);
    })
);

it.effect(
  "an empty selector and no rules decode to a default-deny policy",
  () =>
    Effect.gen(function* () {
      const decoded = yield* decodeNetworkPolicy({
        metadata: {
          creationTimestamp: "2026-11-19T18:24:07Z",
          name: "default-deny-ingress",
          namespace: "agents",
        },
        spec: { podSelector: {}, policyTypes: ["Ingress"] },
      });
      assert.deepEqual(decoded, {
        created: "2026-11-19T18:24:07Z",
        egress: [],
        ingress: [],
        name: "default-deny-ingress",
        namespace: "agents",
        podSelector: {},
        policyTypes: ["Ingress"],
      });
    })
);

it.effect(
  "a policy type or protocol outside the API's sets is a typed issue",
  () =>
    Effect.gen(function* () {
      const sample = panelPolicy("allow-tailscale-to-panel", "agents");
      const foreignType = yield* Effect.exit(
        decodeNetworkPolicy({
          ...sample,
          spec: { ...sample.spec, policyTypes: ["Ingress", "Both"] },
        })
      );
      assert.isTrue(
        Exit.isFailure(foreignType),
        "a policy type the API cannot send"
      );
      const foreignProtocol = yield* Effect.exit(
        decodeNetworkPolicy({
          ...sample,
          spec: {
            ...sample.spec,
            ingress: [{ ports: [{ port: 3001, protocol: "ICMP" }] }],
          },
        })
      );
      assert.isTrue(
        Exit.isFailure(foreignProtocol),
        "a protocol the API cannot send"
      );
      const failure = yield* Effect.flip(
        decodeNetworkPolicy({ metadata: { name: 7 } })
      );
      assert.equal(failure._tag, "KubernetesError");
      assert.equal(failure.kind, "decode");
    })
);

it.effect("the networkpolicy kind is registered for the generic watch", () =>
  Effect.sync(() => {
    assert.include(registeredKinds(), "networkpolicies");
    assert.equal(
      kindFor("networkpolicies")?.path,
      "/apis/networking.k8s.io/v1/networkpolicies"
    );
  })
);

const listBody = (items: readonly unknown[], resourceVersion: string): string =>
  JSON.stringify({ metadata: { resourceVersion }, items });

const watchLine = (type: string, object: unknown): string =>
  JSON.stringify({ type, object });

// Not a NetworkPolicy: the watch and the snapshot must skip it and keep going.
const MALFORMED = { metadata: { name: 7 } };

const panel = panelPolicy("allow-tailscale-to-panel", "agents");
const knowledge = panelPolicy("allow-tailscale-to-knowledge", "agents");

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
        { body: listBody([panel], "1"), status: 200 },
        { body: listBody([panel], "1"), status: 200 },
        { body: listBody([panel, knowledge, MALFORMED], "2"), status: 200 }
      );
      api.watches.push(
        [],
        [
          watchLine("ADDED", knowledge),
          watchLine("ADDED", MALFORMED),
          watchLine("MODIFIED", panel),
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
              watchKind(client, endpoint, networkPolicySpec),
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
        ["allow-tailscale-to-panel", "allow-tailscale-to-knowledge"]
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
