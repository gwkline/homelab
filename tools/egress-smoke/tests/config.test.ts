/* eslint-disable func-names -- Effect test bodies are generator functions; the enclosing it() title names them. */
import { it } from "@effect/vitest";
import { Effect, Exit } from "effect";
import { assert } from "vitest";

import { decodeSettings, egressDefaults } from "../src/config.ts";

it.effect("an empty environment yields the old probe's defaults", () =>
  Effect.gen(function* () {
    const settings = yield* decodeSettings({});
    assert.deepEqual(settings, egressDefaults);
  })
);

it.effect("empty variables fall back instead of becoming zero", () =>
  Effect.gen(function* () {
    const settings = yield* decodeSettings({
      EGRESS_SMOKE_LAN_PORT: "",
      EGRESS_SMOKE_LAN_TARGET: "",
      EGRESS_SMOKE_TIMEOUT_MS: "",
      KUBERNETES_SERVICE_HOST: "",
    });
    assert.deepEqual(settings, egressDefaults);
  })
);

it.effect("reads the wrapper's overrides", () =>
  Effect.gen(function* () {
    const settings = yield* decodeSettings({
      EGRESS_SMOKE_LAN_PORT: "6443",
      EGRESS_SMOKE_LAN_TARGET: "192.168.1.9",
      EGRESS_SMOKE_TIMEOUT_MS: "2500",
      KUBERNETES_SERVICE_HOST: "10.43.0.9",
    });
    assert.deepEqual(settings, {
      kubernetesApiHost: "10.43.0.9",
      lanHost: "192.168.1.9",
      lanPort: 6443,
      timeoutMs: 2500,
    });
  })
);

const fails = (env: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(decodeSettings(env));
    assert.isTrue(Exit.isFailure(exit));
  });

it.effect("a zero or negative deadline is an invalid value", () =>
  Effect.gen(function* () {
    yield* fails({ EGRESS_SMOKE_TIMEOUT_MS: "0" });
    yield* fails({ EGRESS_SMOKE_TIMEOUT_MS: "-1" });
    yield* fails({ EGRESS_SMOKE_TIMEOUT_MS: "1.5" });
    yield* fails({ EGRESS_SMOKE_TIMEOUT_MS: "soon" });
  })
);

it.effect("a port outside 1..65535 is an invalid value", () =>
  Effect.gen(function* () {
    yield* fails({ EGRESS_SMOKE_LAN_PORT: "0" });
    yield* fails({ EGRESS_SMOKE_LAN_PORT: "65536" });
    yield* fails({ EGRESS_SMOKE_LAN_PORT: "https" });
  })
);

it.effect("a bad value surfaces as the invalid kind", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(
      decodeSettings({ EGRESS_SMOKE_LAN_PORT: "70000" })
    );
    assert.equal(error.kind, "invalid");
  })
);
