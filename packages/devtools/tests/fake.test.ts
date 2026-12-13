import { it } from "@effect/vitest";
import type { DevTool } from "@homelab/domain/devtool";
import { Cause, Effect, Exit } from "effect";
import { assert } from "vitest";

import { DevTools } from "../src/devtools.ts";
import { DevToolsError } from "../src/errors.ts";
import { DevToolsDown, DevToolsFake } from "../src/fake.ts";

const tool: DevTool = {
  category: "agents",
  dependsOn: "deploy/example/base",
  description: "An example tool.",
  enabled: true,
  icon: "Wrench",
  name: "Example",
  noEmbed: true,
  probe: {
    namespace: "agents",
    path: "/healthz",
    port: 80,
    service: "example",
  },
  urlTemplate: "https://example.{tailnet}",
};

const fixture = {
  catalogue: [tool],
  pods: [{ labels: { app: "example" }, namespace: "agents", ready: true }],
  probes: { "agents/example": { kind: "ok" as const, status: 200 } },
  services: {
    "agents/example": { ports: [80], selector: { app: "example" } },
  },
  tailnet: "tailtest.example",
};

const firstError = <A>(
  effect: Effect.Effect<A, DevToolsError>
): Effect.Effect<DevToolsError> =>
  Effect.flatMap(Effect.exit(effect), (result) => {
    if (Exit.isSuccess(result)) {
      return Effect.die(new Error("expected a failure"));
    }
    const error = Cause.squash(result.cause);
    if (error instanceof DevToolsError) {
      return Effect.succeed(error);
    }
    return Effect.die(new Error("expected a typed DevToolsError"));
  });

it.effect("the fake answers the snapshot it was given", () =>
  Effect.gen(function* () {
    const devtools = yield* DevTools;
    const snapshot = yield* devtools.snapshot;
    assert.deepEqual(snapshot.tailnet, {
      configured: true,
      name: "tailtest.example",
    });
    assert.equal(snapshot.tools.length, 1);
    const [only] = snapshot.tools;
    assert.ok(only);
    assert.equal(only.tool.name, "Example");
    assert.equal(only.health.status, "healthy");
    assert.equal(only.health.url, "https://example.tailtest.example");
  }).pipe(Effect.provide(DevToolsFake(fixture)))
);

it.effect("the down layer fails as a typed network error", () =>
  Effect.gen(function* () {
    const devtools = yield* DevTools;
    const error = yield* firstError(devtools.snapshot);
    assert.equal(error.kind, "network");
  }).pipe(Effect.provide(DevToolsDown))
);
