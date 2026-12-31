import { writeFileSync } from "node:fs";

import { it } from "@effect/vitest";
import { Kubernetes } from "@homelab/k8s/kubernetes";
import { Effect, Exit, Logger, Stream } from "effect";
import { assert } from "vitest";

import { decodeNamespaceJson, namespaceSpec } from "../src/kinds/namespace.ts";
import { kindFor, registeredKinds } from "../src/registry.ts";
import { confirmed } from "./confirmed.ts";
import { GONE_LINE, session, startFakeApi } from "./fake-api.ts";

// The API's namespace objects, one per Pod Security shape this cluster
// runs. They carry the labels the deploy manifests declare, not a
// hand-invented level, so the decoder is exercised against the real wire
// shape.
const agents = {
  metadata: {
    creationTimestamp: "2026-11-19T18:24:07Z",
    labels: {
      "pod-security.kubernetes.io/audit": "restricted",
      "pod-security.kubernetes.io/enforce": "restricted",
      "pod-security.kubernetes.io/warn": "restricted",
    },
    name: "agents",
  },
  status: { phase: "Active" },
};

const kubeSystem = {
  metadata: {
    creationTimestamp: "2026-10-07T18:18:41Z",
    labels: { "pod-security.kubernetes.io/enforce": "privileged" },
    name: "kube-system",
  },
  status: { phase: "Active" },
};

const cosignSystem = {
  metadata: {
    creationTimestamp: "2026-11-06T09:12:55Z",
    labels: {
      "pod-security.kubernetes.io/audit": "restricted",
      "pod-security.kubernetes.io/enforce": "baseline",
      "pod-security.kubernetes.io/warn": "restricted",
    },
    name: "cosign-system",
  },
  status: { phase: "Active" },
};

it.effect("a namespace decodes to the domain projection field for field", () =>
  Effect.gen(function* () {
    const decoded = yield* decodeNamespaceJson(agents);
    assert.deepEqual(decoded, {
      created: "2026-11-19T18:24:07Z",
      name: "agents",
      phase: "Active",
      labels: {
        "pod-security.kubernetes.io/audit": "restricted",
        "pod-security.kubernetes.io/enforce": "restricted",
        "pod-security.kubernetes.io/warn": "restricted",
      },
      podSecurity: {
        audit: "restricted",
        enforce: "restricted",
        warn: "restricted",
      },
    });
  })
);

it.effect("each Pod Security level decodes as its own label", () =>
  Effect.gen(function* () {
    const decoded = yield* decodeNamespaceJson(cosignSystem);
    assert.deepEqual(decoded.podSecurity, {
      audit: "restricted",
      enforce: "baseline",
      warn: "restricted",
    });
  })
);

it.effect("an absent Pod Security label stays null, never a default", () =>
  Effect.gen(function* () {
    const decoded = yield* decodeNamespaceJson(kubeSystem);
    assert.deepEqual(decoded.podSecurity, {
      audit: null,
      enforce: "privileged",
      warn: null,
    });
  })
);

it.effect("unrelated labels are ignored, not mistaken for Pod Security", () =>
  Effect.gen(function* () {
    const decoded = yield* decodeNamespaceJson({
      ...agents,
      metadata: {
        ...agents.metadata,
        labels: {
          "kubernetes.io/metadata.name": "agents",
          "external.example/secret-label": "hidden",
          "app.kubernetes.io/name": "console",
        },
      },
    });
    assert.deepEqual(decoded.podSecurity, {
      audit: null,
      enforce: null,
      warn: null,
    });
    assert.deepEqual(decoded.labels, {
      "kubernetes.io/metadata.name": "agents",
      "app.kubernetes.io/name": "console",
    });
  })
);

it.effect("a namespace being deleted decodes as Terminating", () =>
  Effect.gen(function* () {
    const decoded = yield* decodeNamespaceJson({
      ...agents,
      status: { phase: "Terminating" },
    });
    assert.equal(decoded.phase, "Terminating");
  })
);

it.effect("an unknown phase is rejected at the boundary", () =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(
      decodeNamespaceJson({ ...agents, status: { phase: "Deleting" } })
    );
    assert.isTrue(Exit.isFailure(exit));
  })
);

it.effect("an unknown Pod Security level is rejected, never carried", () =>
  Effect.gen(function* () {
    for (const label of [
      "pod-security.kubernetes.io/audit",
      "pod-security.kubernetes.io/enforce",
      "pod-security.kubernetes.io/warn",
    ]) {
      const exit = yield* Effect.exit(
        decodeNamespaceJson({
          ...agents,
          metadata: { ...agents.metadata, labels: { [label]: "unrestricted" } },
        })
      );
      assert.isTrue(Exit.isFailure(exit), label);
    }
  })
);

it.effect("a namespace missing a required field is rejected", () =>
  Effect.gen(function* () {
    for (const broken of [
      {
        ...agents,
        metadata: { ...agents.metadata, creationTimestamp: undefined },
      },
      { ...agents, metadata: { ...agents.metadata, name: undefined } },
      { ...agents, status: {} },
    ]) {
      const exit = yield* Effect.exit(decodeNamespaceJson(broken));
      assert.isTrue(Exit.isFailure(exit));
    }
  })
);

it("the namespace kind is registered under its watch path", () => {
  assert.include(registeredKinds(), "namespaces");
  assert.equal(kindFor("namespaces")?.path, "/api/v1/namespaces");
});

const TOKEN_FILE = "/tmp/k8s-namespace-test-token";

const line = (
  type: "ADDED" | "MODIFIED" | "DELETED",
  object: unknown
): string => JSON.stringify({ type, object });

const listBody = (items: readonly unknown[], resourceVersion: string) =>
  JSON.stringify({ items, metadata: { resourceVersion } });

const sandbox = {
  metadata: {
    creationTimestamp: "2026-11-24T07:03:20Z",
    labels: {
      "pod-security.kubernetes.io/audit": "restricted",
      "pod-security.kubernetes.io/enforce": "restricted",
      "pod-security.kubernetes.io/warn": "restricted",
    },
    name: "sandbox",
  },
  status: { phase: "Active" },
};

it.live(
  "a watch delivers snapshot, add, modify and delete, skipping a bad object",
  () =>
    Effect.gen(function* () {
      const api = yield* startFakeApi();
      writeFileSync(TOKEN_FILE, "token-one");
      api.lists.push({ body: listBody([agents], "1"), status: 200 });
      api.watches.push([
        line("ADDED", sandbox),
        // Not a namespace: the watch must log it and keep going.
        line("ADDED", { metadata: { name: "broken" } }),
        line("MODIFIED", { ...agents, status: { phase: "Terminating" } }),
        line("DELETED", kubeSystem),
      ]);

      const warnings: string[] = [];
      const collector = Logger.make((options) => {
        warnings.push(String(options.message));
      });

      const kubernetes = yield* Effect.provide(
        Kubernetes,
        session(api, TOKEN_FILE)
      );
      const events = yield* Stream.runCollect(
        Stream.take(confirmed(kubernetes.watchKind(namespaceSpec)), 4)
      ).pipe(Effect.provide(Logger.layer([collector])));

      const summary = [...events].map((event) =>
        event.type === "SYNC"
          ? { names: event.values.map((value) => value.name), type: event.type }
          : {
              name: event.value.name,
              phase: event.value.phase,
              type: event.type,
            }
      );
      assert.deepEqual(summary, [
        { names: ["agents"], type: "SYNC" },
        { name: "sandbox", phase: "Active", type: "ADDED" },
        { name: "agents", phase: "Terminating", type: "MODIFIED" },
        { name: "kube-system", phase: "Active", type: "DELETED" },
      ]);
      assert.isTrue(
        warnings.some((warning) =>
          warning.includes("skipping an undecodable object")
        ),
        "the bad object is logged, not dropped silently"
      );
      yield* api.close;
    })
);

const SANDBOX_ADDED = JSON.stringify({ type: "ADDED", object: sandbox });

it.live("an ERROR envelope resyncs with a fresh namespace snapshot", () =>
  Effect.gen(function* () {
    const api = yield* startFakeApi();
    writeFileSync(TOKEN_FILE, "token-one");
    api.lists.push({ body: listBody([sandbox], "1"), status: 200 });
    api.watches.push([GONE_LINE]);
    api.lists.push({
      body: listBody([{ ...sandbox, status: { phase: "Terminating" } }], "2"),
      status: 200,
    });
    api.watches.push([SANDBOX_ADDED]);

    const kubernetes = yield* Effect.provide(
      Kubernetes,
      session(api, TOKEN_FILE)
    );
    const syncs = yield* Stream.runCollect(
      Stream.take(
        Stream.filter(
          confirmed(kubernetes.watchKind(namespaceSpec)),
          (event) => event.type === "SYNC"
        ),
        2
      )
    );
    const phases = [...syncs].map((event) =>
      event.type === "SYNC" ? event.values.map((value) => value.phase) : []
    );
    assert.deepEqual(phases, [["Active"], ["Terminating"]]);
    yield* api.close;
  })
);
