import { describe, expect, it, vi } from "@effect/vitest";
import { makeProcessFake, makeProcessScript } from "@homelab/process/fake";
import { Console, Effect, Schema } from "effect";

import { configureRoute } from "./configure-route.ts";

const suffix = ".ts.net";
const route = { address: "100.64.0.0", hostname: `GPU.example${suffix}` };
const manifestJson = Schema.fromJsonString(Schema.Unknown);
const fixtureJson = Schema.encodeSync(manifestJson);
const namespace = "email-agent";
const name = "email-classifier-gpu-route";
const spec = {
  egress: [
    {
      ports: [{ port: 8443, protocol: "TCP" }],
      to: [{ ipBlock: { cidr: "100.64.0.0/32" } }],
    },
  ],
  podSelector: { matchLabels: { app: "email-classifier" } },
  policyTypes: ["Egress"],
};
const reply = (stdout = "", exitCode = 0) => ({
  command: "kubectl" as const,
  exitCode,
  stderr: "",
  stdout,
});

const setup = (...results: ReturnType<typeof reply>[]) => {
  const script = makeProcessScript();
  script.results.push(...results);
  const log = vi.fn();
  const run = (input = route) =>
    configureRoute(input).pipe(
      Effect.provide(makeProcessFake(script)),
      Effect.provideService(Console.Console, { ...console, log })
    );
  return { log, run, script };
};

describe("configure-route", () => {
  it.effect(
    "applies the two Kubernetes objects and verifies their exact configuration",
    () =>
      Effect.gen(function* verifiesObjects() {
        const { log, run, script } = setup(
          reply(),
          reply(
            fixtureJson({ data: route, metadata: { resourceVersion: "1" } })
          ),
          reply(fixtureJson({ spec }))
        );
        yield* run();
        const [apply, ...reads] = script.calls;
        expect(apply).toMatchObject({
          args: [
            "--namespace",
            namespace,
            "apply",
            "--server-side",
            "--field-manager=email-gpu-route",
            "-f",
            "-",
          ],
          command: "kubectl",
        });
        expect(
          yield* Schema.decodeUnknownEffect(manifestJson)(apply?.stdin)
        ).toEqual({
          apiVersion: "v1",
          items: [
            {
              apiVersion: "v1",
              data: route,
              kind: "ConfigMap",
              metadata: { name, namespace },
            },
            {
              apiVersion: "networking.k8s.io/v1",
              kind: "NetworkPolicy",
              metadata: { name, namespace },
              spec,
            },
          ],
          kind: "List",
        });
        expect(reads).toEqual(
          ["configmap", "networkpolicy"].map((kind) => ({
            args: ["-n", namespace, "get", kind, name, "-o", "json"],
            command: "kubectl",
          }))
        );
        expect(log.mock.calls).toEqual([
          [`VERIFIED configmap ${name}`],
          [`VERIFIED networkpolicy ${name}`],
        ]);
      })
  );

  it.effect.each([
    "",
    "100.63.255.255",
    "100.128.0.0",
    "100.064.0.1",
    "100.64.0.256",
    "::ffff:100.64.0.1",
  ])("rejects address %j without calling kubectl", (address) =>
    Effect.gen(function* rejectsAddress() {
      const { run, script } = setup();
      const error = yield* Effect.flip(run({ ...route, address }));
      expect(error.message).toContain(
        "address must be an IPv4 Tailscale address"
      );
      expect(script.calls).toEqual([]);
    })
  );

  it.effect.each([
    "",
    "gpu.example.com",
    "gpu.EXAMPLE.TS.NET",
    `gpu_1${suffix}`,
    "é.ts.net",
    `gpu${suffix}\n`,
  ])("rejects hostname %j without calling kubectl", (hostname) =>
    Effect.gen(function* rejectsHostname() {
      const { run, script } = setup();
      const error = yield* Effect.flip(run({ ...route, hostname }));
      expect(error.message).toContain(
        "hostname must be a tailnet .ts.net DNS name"
      );
      expect(script.calls).toEqual([]);
    })
  );

  it.effect("does not read back objects if apply fails", () =>
    Effect.gen(function* rejectsApply() {
      const { log, run, script } = setup(reply("", 1));
      const error = yield* Effect.flip(run());
      expect(error.message).toContain("kubectl exited with code 1");
      expect(script.calls).toHaveLength(1);
      expect(log).not.toHaveBeenCalled();
    })
  );

  it.effect.each([
    "",
    "not JSON",
    fixtureJson({ data: { ...route, extra: "value" } }),
  ])("fails verification of ConfigMap output %j", (stdout) =>
    Effect.gen(function* rejectsConfigMap() {
      const { log, run, script } = setup(reply(), reply(stdout));
      yield* Effect.flip(run());
      expect(script.calls).toHaveLength(2);
      expect(log).not.toHaveBeenCalled();
    })
  );

  it.effect("fails verification of a NetworkPolicy with wider egress", () =>
    Effect.gen(function* rejectsPolicy() {
      const { log, run } = setup(
        reply(),
        reply(fixtureJson({ data: route })),
        reply(fixtureJson({ spec: { ...spec, egress: [{}] } }))
      );
      const error = yield* Effect.flip(run());
      expect(error.message).toContain(
        "Unexpected configuration in networkpolicy"
      );
      expect(log.mock.calls).toEqual([[`VERIFIED configmap ${name}`]]);
    })
  );
});
