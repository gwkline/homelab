import { it } from "@effect/vitest";
import {
  ConfigProvider,
  Effect,
  Exit,
  Layer,
  Redacted,
  Result,
  Schema,
} from "effect";
import { assert } from "vitest";

import {
  ConsoleConfig,
  ConsoleConfigLive,
  ConsoleConfigService,
  ConsoleConfigTest,
  consoleDefaults,
  consoleVariables,
} from "../src/console.ts";
import {
  auditDocumentation,
  recordingProvider,
  Variable,
} from "../src/documented.ts";

const documented = Object.values(consoleVariables);

const liveLayer = (env: Readonly<Record<string, string>>) =>
  ConsoleConfigLive.pipe(
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord(env)))
  );

it("every catalogue entry is a well-formed variable", () => {
  for (const variable of documented) {
    const decoded = Schema.decodeResult(Variable)(variable);
    assert.isTrue(Result.isSuccess(decoded), variable.name);
  }
});

it.effect("the documentation covers exactly the keys the Config reads", () =>
  Effect.gen(function* () {
    const recorder = recordingProvider({});
    yield* ConsoleConfig.parse(recorder.provider);
    const errors = auditDocumentation(documented, recorder.requested());
    assert.deepEqual(
      errors.map((error) => `${error.kind}:${error.variable}`),
      []
    );
  })
);

it.effect("an empty environment yields the documented defaults", () =>
  Effect.gen(function* () {
    const settings = yield* ConsoleConfig.parse(
      ConfigProvider.fromEnvRecord({})
    );
    assert.deepEqual(settings, consoleDefaults);
  })
);

it.effect("the live layer reads a fake environment", () =>
  Effect.gen(function* () {
    const settings = yield* Effect.provide(
      ConsoleConfigService,
      liveLayer({
        CONSOLE_PORT: "9100",
        CONSOLE_TRUST_TAILNET_LOGIN: "true",
        KUBERNETES_SERVICE_HOST: "10.43.0.1",
        KUBERNETES_SERVICE_PORT: "443",
        CONSOLE_AUTH_DIR: "/secrets-console-auth",
        CONSOLE_K8S_BASE: "https://kube.test:6443",
        CONSOLE_K8S_TOKEN: "override-token",
        VICTORIA_METRICS_BASE: "http://metrics.test:8428",
        VICTORIA_METRICS_TIMEOUT_MS: "2500",
      })
    );
    assert.equal(settings.port, 9100);
    assert.isTrue(settings.trustTailnetLogin);
    assert.equal(settings.authDir, "/secrets-console-auth");
    assert.equal(settings.kubernetesBase, "https://kube.test:6443");
    assert.equal(settings.kubernetesServiceHost, "10.43.0.1");
    assert.equal(settings.metricsBase, "http://metrics.test:8428");
    assert.equal(settings.metricsTimeoutMs, 2500);
    if (settings.kubernetesToken === null) {
      assert.fail("the override token should be present");
    } else {
      assert.equal(Redacted.value(settings.kubernetesToken), "override-token");
    }
  })
);

it.effect("a port outside 1..65535 is an invalid value", () =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(
      ConsoleConfig.parse(ConfigProvider.fromEnvRecord({ CONSOLE_PORT: "0" }))
    );
    assert.isTrue(Exit.isFailure(exit));
  })
);

it.effect("a non-boolean trust flag is an invalid value", () =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(
      ConsoleConfig.parse(
        ConfigProvider.fromEnvRecord({ CONSOLE_TRUST_TAILNET_LOGIN: "maybe" })
      )
    );
    assert.isTrue(Exit.isFailure(exit));
  })
);

it.effect("a zero metrics deadline is an invalid value", () =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(
      ConsoleConfig.parse(
        ConfigProvider.fromEnvRecord({ VICTORIA_METRICS_TIMEOUT_MS: "0" })
      )
    );
    assert.isTrue(Exit.isFailure(exit));
  })
);

it.effect("a bad value surfaces as the invalid kind", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(
      Effect.provide(ConsoleConfigService, liveLayer({ CONSOLE_PORT: "70000" }))
    );
    assert.equal(error.kind, "invalid");
    assert.equal(error.app, "console");
  })
);

it.effect("the test layer starts from the defaults and applies overrides", () =>
  Effect.gen(function* () {
    const settings = yield* Effect.provide(
      ConsoleConfigService,
      ConsoleConfigTest({ port: 9999 })
    );
    assert.equal(settings.port, 9999);
    assert.equal(settings.metricsTimeoutMs, consoleDefaults.metricsTimeoutMs);
    assert.equal(settings.kubernetesToken, null);
  })
);

it("a read with no catalogue entry is reported as undocumented", () => {
  const [first] = documented;
  assert.isDefined(first);
  const errors = auditDocumentation([], [first.name]);
  assert.deepEqual(
    errors.map((error) => `${error.kind}:${error.variable}`),
    [`undocumented:${first.name}`]
  );
});

it("a catalogue entry the Config never reads is reported as stale", () => {
  const [first] = documented;
  assert.isDefined(first);
  const errors = auditDocumentation([first], []);
  assert.deepEqual(
    errors.map((error) => `${error.kind}:${error.variable}`),
    [`stale:${first.name}`]
  );
});

it("the same variable described twice is reported as duplicate", () => {
  const [first] = documented;
  assert.isDefined(first);
  const errors = auditDocumentation([first, first], [first.name]);
  assert.deepEqual(
    errors.map((error) => `${error.kind}:${error.variable}`),
    [`duplicate:${first.name}`]
  );
});

it("a required variable with a fallback is reported as malformed", () => {
  const errors = auditDocumentation(
    [
      {
        fallback: "value",
        name: "REQUIRED_WITH_FALLBACK",
        purpose: "contradicts itself",
        required: true,
        secret: false,
      },
    ],
    ["REQUIRED_WITH_FALLBACK"]
  );
  assert.deepEqual(
    errors.map((error) => `${error.kind}:${error.variable}`),
    ["malformed:REQUIRED_WITH_FALLBACK"]
  );
});
