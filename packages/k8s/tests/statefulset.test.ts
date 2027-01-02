// The StatefulSet kind against both boundaries it crosses: the decoder from
// an API object to the domain projection, and the generic watch that skips a
// bad object instead of ending the stream. The wire fixtures below are
// StatefulSets, so the watch path is exercised with this kind's own decoder.
import { writeFileSync } from "node:fs";

import { it } from "@effect/vitest";
import { Kubernetes } from "@homelab/k8s/kubernetes";
import { Effect, Exit, Logger, Stream } from "effect";
import { assert } from "vitest";

import {
  decodeStatefulSetJson,
  statefulSetFromJson,
  statefulSetSpec,
} from "../src/kinds/statefulset.ts";
import { confirmed } from "./confirmed.ts";
import { startFakeApi, session, TOKEN_FILE } from "./fake-api.ts";

const container = (name: string, image: string) => ({ image, name });

const apiStatefulSet = (name: string) => ({
  metadata: {
    creationTimestamp: "2026-11-18T04:12:31Z",
    name,
    namespace: "agents",
  },
  spec: {
    podManagementPolicy: "OrderedReady",
    replicas: 1,
    serviceName: `${name}-headless`,
    template: {
      spec: {
        containers: [
          {
            image: `ghcr.io/gwkline/homelab/${name}:latest`,
            name,
          },
        ],
        initContainers: [
          {
            image: `ghcr.io/gwkline/homelab/${name}:latest`,
            name: "skills-sync",
          },
        ],
      },
    },
    updateStrategy: { type: "RollingUpdate" },
  },
  status: {
    availableReplicas: 1,
    currentReplicas: 1,
    currentRevision: `${name}-6b9f8c7d5`,
    readyReplicas: 1,
    updateRevision: `${name}-6b9f8c7d5`,
    updatedReplicas: 1,
  },
});

const listBody = (items: readonly unknown[], resourceVersion: string): string =>
  JSON.stringify({ items, metadata: { resourceVersion } });

const watchLine = (type: string, object: unknown): string =>
  JSON.stringify({ object, type });

const MALFORMED_OBJECT = { metadata: { name: "broken" } };

it.effect("a StatefulSet decodes into the domain projection", () =>
  Effect.gen(function* () {
    const decoded = yield* decodeStatefulSetJson(apiStatefulSet("hermes"));
    const projected = statefulSetFromJson(decoded);
    assert.deepEqual(projected, {
      availableReplicas: 1,
      containers: [
        {
          image: "ghcr.io/gwkline/homelab/hermes:latest",
          name: "skills-sync",
        },
        { image: "ghcr.io/gwkline/homelab/hermes:latest", name: "hermes" },
      ],
      created: "2026-11-18T04:12:31Z",
      currentReplicas: 1,
      currentRevision: "hermes-6b9f8c7d5",
      name: "hermes",
      namespace: "agents",
      podManagementPolicy: "OrderedReady",
      readyReplicas: 1,
      replicas: 1,
      serviceName: "hermes-headless",
      updateRevision: "hermes-6b9f8c7d5",
      updateStrategy: "RollingUpdate",
      updatedReplicas: 1,
    });
  })
);

it.effect("omitted fields take the API's own defaults", () =>
  Effect.gen(function* () {
    const decoded = yield* decodeStatefulSetJson({
      metadata: {
        creationTimestamp: "2026-11-18T04:12:31Z",
        name: "executor",
        namespace: "agents",
      },
      spec: {
        serviceName: "executor",
        template: {
          spec: {
            containers: [container("executor", "ghcr.io/x/executor:1")],
          },
        },
      },
    });
    const projected = statefulSetFromJson(decoded);
    assert.equal(projected.replicas, 1);
    assert.equal(projected.podManagementPolicy, "OrderedReady");
    assert.equal(projected.updateStrategy, "RollingUpdate");
    assert.equal(projected.availableReplicas, 0);
    assert.equal(projected.currentReplicas, 0);
    assert.equal(projected.readyReplicas, 0);
    assert.equal(projected.updatedReplicas, 0);
    assert.isNull(projected.currentRevision);
    assert.isNull(projected.updateRevision);
  })
);

it.effect("an impossible replica count is an issue, not a clamp", () =>
  Effect.gen(function* () {
    const negative = apiStatefulSet("hermes");
    const exit = yield* Effect.exit(
      decodeStatefulSetJson({
        ...negative,
        status: { ...negative.status, readyReplicas: -1 },
      })
    );
    assert.isTrue(Exit.isFailure(exit));
  })
);

it.effect(
  "a malformed object fails in the error channel, not by throwing",
  () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(decodeStatefulSetJson({ metadata: 4 }));
      assert.isTrue(Exit.isFailure(exit));
    })
);

it.live(
  "an undecodable object is skipped and logged while add, modify and delete flow",
  () =>
    Effect.gen(function* () {
      const api = yield* startFakeApi();
      writeFileSync(TOKEN_FILE, "token-one");
      api.lists.push({
        body: listBody([apiStatefulSet("hermes"), MALFORMED_OBJECT], "1"),
        status: 200,
      });
      api.watches.push([
        watchLine("ADDED", apiStatefulSet("t3code")),
        watchLine("ADDED", MALFORMED_OBJECT),
        watchLine("MODIFIED", apiStatefulSet("t3code")),
        watchLine("DELETED", apiStatefulSet("t3code")),
      ]);

      const warnings: string[] = [];
      const collector = Logger.make(({ logLevel, message }) => {
        if (logLevel === "Warn") {
          warnings.push(String(message));
        }
      });

      const kubernetes = yield* Effect.provide(
        Kubernetes,
        session(api, TOKEN_FILE)
      );
      const events = yield* Stream.runCollect(
        Stream.take(
          Stream.filter(
            confirmed(kubernetes.watchKind(statefulSetSpec)),
            (event) => event.type !== "SYNC"
          ),
          3
        )
      ).pipe(Effect.provide(Logger.layer([collector])));

      assert.deepEqual(
        [...events].map((event) => event.type),
        ["ADDED", "MODIFIED", "DELETED"]
      );
      assert.isTrue(
        warnings.some((line) =>
          line.includes("skipping an undecodable object")
        ),
        "the skipped object is logged"
      );
      yield* api.close;
    })
);

it.live("a reconnect's SYNC replaces the snapshot", () =>
  Effect.gen(function* () {
    const api = yield* startFakeApi();
    writeFileSync(TOKEN_FILE, "token-one");
    api.lists.push({
      body: listBody([apiStatefulSet("hermes")], "1"),
      status: 200,
    });
    api.watches.push([]);
    api.lists.push({
      body: listBody([apiStatefulSet("t3code")], "2"),
      status: 200,
    });
    api.watches.push([watchLine("ADDED", apiStatefulSet("t3code"))]);

    const kubernetes = yield* Effect.provide(
      Kubernetes,
      session(api, TOKEN_FILE)
    );
    const events = yield* Stream.runCollect(
      Stream.take(
        Stream.filter(
          confirmed(kubernetes.watchKind(statefulSetSpec)),
          (event) => event.type === "SYNC"
        ),
        2
      )
    );

    const names = [...events].map((event) =>
      event.type === "SYNC" ? event.values.map((value) => value.name) : []
    );
    assert.deepEqual(names, [["hermes"], ["t3code"]]);
    yield* api.close;
  })
);
