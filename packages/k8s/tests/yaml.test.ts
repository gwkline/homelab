// The YAML rendering: the strip list proven by what the output contains,
// and the live read driven by a fake API server's objects. The Secret
// assertion is the security story — the test fails if the data leaks,
// rather than passing because no leak test exists.
import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { assert } from "vitest";

import { objectYaml, renderObjectYaml } from "../src/yaml.ts";
import { FORBIDDEN_BODY, startFakeApi } from "./fake-api.ts";

// The same service wiring the live boundary uses, pointed at the fake
// server. No token file is configured, so the override serves anonymously
// exactly as a local kind cluster may.
const providerFor = (port: number) =>
  Layer.mergeAll(
    FetchHttpClient.layer,
    NodeFileSystem.layer,
    Layer.succeed(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromEnvRecord({
        CONSOLE_K8S_BASE: `http://127.0.0.1:${port}`,
      })
    )
  );

const SECRET_DATA = "aHVudGVyMg==";
const SECRET_STRING_DATA = "plain-token";

// Built at module scope: the test only scripts a response, it never parses
// one, so the wire body is data rather than an Effect step that could fail.
const podBody = JSON.stringify({
  apiVersion: "v1",
  kind: "Pod",
  metadata: {
    managedFields: [{ manager: "kubelet" }],
    name: "console-0",
    namespace: "agents",
  },
  spec: { containers: [{ image: "console:latest", name: "console" }] },
  status: { phase: "Running" },
});

const secretObject = {
  apiVersion: "v1",
  data: { password: SECRET_DATA },
  kind: "Secret",
  metadata: {
    labels: { app: "database" },
    managedFields: [{ manager: "kubectl", operation: "Apply" }],
    name: "db-password",
    namespace: "agents",
  },
  stringData: { token: SECRET_STRING_DATA },
  type: "Opaque",
};

it.effect(
  "a Secret renders with data and managed fields gone, and its other fields intact",
  () =>
    Effect.gen(function* () {
      const yaml = yield* renderObjectYaml(secretObject);
      assert.notInclude(
        yaml,
        SECRET_DATA,
        "the Secret's base64 data never reaches the output"
      );
      assert.notInclude(
        yaml,
        SECRET_STRING_DATA,
        "the Secret's stringData never reaches the output"
      );
      assert.notInclude(yaml, "managedFields", "managed fields are stripped");
      assert.include(yaml, "kind: Secret");
      assert.include(yaml, "name: db-password");
      assert.include(yaml, "app: database");
      assert.include(yaml, "type: Opaque");
    })
);

it.effect(
  "a non-Secret keeps its data: the strip list is secret-specific",
  () =>
    Effect.gen(function* () {
      const yaml = yield* renderObjectYaml({
        apiVersion: "v1",
        data: { mode: "production" },
        kind: "ConfigMap",
        metadata: {
          managedFields: [{ manager: "kubectl" }],
          name: "settings",
        },
      });
      assert.include(yaml, "mode: production");
      assert.notInclude(yaml, "managedFields");
    })
);

it.effect(
  "an unknown kind and a malformed object are distinct typed errors",
  () =>
    Effect.gen(function* () {
      const services = Layer.mergeAll(
        FetchHttpClient.layer,
        NodeFileSystem.layer
      );
      const unknown = yield* Effect.provide(
        Effect.flip(objectYaml({ kind: "widgets", name: "widget-1" })),
        services
      );
      assert.equal(unknown.kind, "config");
      assert.include(unknown.message, "unknown kind widgets");

      const malformed = yield* Effect.flip(
        renderObjectYaml({ metadata: { name: 7 } })
      );
      assert.equal(malformed.kind, "decode");
      assert.notEqual(unknown.kind, malformed.kind);
    })
);

it.effect(
  "a namespaced kind without a namespace is a configuration error",
  () =>
    Effect.gen(function* () {
      const services = Layer.mergeAll(
        FetchHttpClient.layer,
        NodeFileSystem.layer
      );
      const error = yield* Effect.provide(
        Effect.flip(objectYaml({ kind: "pods", name: "console" })),
        services
      );
      assert.equal(error.kind, "config");
      assert.include(error.message, "namespace is required");
    })
);

it.live(
  "the live read renders the fake server's object with managed fields stripped",
  () =>
    Effect.gen(function* () {
      const api = yield* startFakeApi();
      api.lists.push({ status: 200, body: podBody });

      const yaml = yield* Effect.provide(
        objectYaml({ kind: "pods", name: "console-0", namespace: "agents" }),
        providerFor(api.port)
      );
      assert.include(yaml, "name: console-0");
      assert.include(yaml, "phase: Running");
      assert.notInclude(yaml, "managedFields");
      yield* api.close;
    })
);

it.live("a refused read surfaces the status instead of an object", () =>
  Effect.gen(function* () {
    const api = yield* startFakeApi();
    api.lists.push({ status: 403, body: FORBIDDEN_BODY });

    const error = yield* Effect.provide(
      Effect.flip(objectYaml({ kind: "nodes", name: "server" })),
      providerFor(api.port)
    );
    assert.equal(error.kind, "list");
    assert.equal(error.status, 403);
    yield* api.close;
  })
);
