import { NodeServices } from "@effect/platform-node";
import { assert, expect, it, layer } from "@effect/vitest";
import { Process } from "@homelab/process";
import { ProcessLive } from "@homelab/process/live";
import { Context, Effect, Layer } from "effect";

import { deployerTargets } from "../../apps-iac/src/deployer-boundary.ts";
import { helmCommand, waitForCrds } from "../src/actions.ts";
import {
  foundations,
  fromCaller,
  kustomize,
  manifestFile,
  objectId,
  parseObjects,
} from "../src/objects.ts";
import type { KubeObject } from "../src/objects.ts";
import { sources } from "../src/stack.ts";

const stackObjects = Effect.gen(function* stackObjects() {
  const files = yield* Effect.forEach(Object.values(sources.files), (path) =>
    manifestFile(path)
  );
  const bases = yield* Effect.forEach(
    Object.values(sources.kustomizations),
    kustomize,
    { concurrency: 2 }
  );
  return [...files, ...bases].flat();
});

const StackObjects = Context.Service<{
  readonly render: typeof stackObjects;
}>("bootstrap-iac/test/StackObjects");
const Live = Layer.effect(
  StackObjects,
  Effect.map(Effect.cached(stackObjects), (render) => ({ render }))
).pipe(Layer.provideMerge(Layer.provide(ProcessLive, NodeServices.layer)));

// Rendering the kustomize bases outlasts the 5s default on a loaded runner.
const RENDER_TIMEOUT = 60_000;

const identity = ({ apiVersion, kind, metadata }: KubeObject) =>
  [apiVersion.split("/")[0], kind, metadata.namespace, metadata.name].join("/");

layer(Live, { timeout: "60 seconds" })("bootstrap stack objects", (test) => {
  test.effect(
    "gives every object its own resource id",
    () =>
      Effect.gen(function* uniqueIds() {
        const { render } = yield* StackObjects;
        const ids = (yield* render).map(objectId);
        expect(ids.length).toBeGreaterThan(50);
        expect(new Set(ids).size).toBe(ids.length);
      }),
    RENDER_TIMEOUT
  );

  test.effect(
    "pins the Barman operator and sidecar and retains cert-manager TLS",
    () =>
      Effect.gen(function* barmanTls() {
        const objects = yield* kustomize(
          sources.kustomizations.pluginBarmanCloud
        );
        const find = (kind: string, name: string) =>
          objects.find(
            ({ kind: type, metadata }) =>
              type === kind && metadata.name === name
          );
        const digest = "@sha256:[0-9a-f]{64}$";
        expect(find("Deployment", "barman-cloud")?.["spec"]).toMatchObject({
          template: {
            spec: {
              containers: [
                expect.objectContaining({
                  env: [
                    {
                      name: "SIDECAR_IMAGE",
                      value: expect.stringMatching(
                        new RegExp(
                          `plugin-barman-cloud-sidecar:.*${digest}`,
                          "u"
                        )
                      ),
                    },
                  ],
                  image: expect.stringMatching(
                    new RegExp(`plugin-barman-cloud:.*${digest}`, "u")
                  ),
                }),
              ],
            },
          },
        });
        expect(find("Issuer", "selfsigned-issuer")).toBeDefined();
        for (const peer of ["client", "server"]) {
          expect(
            find("Certificate", `barman-cloud-${peer}`)?.["spec"]
          ).toMatchObject({
            issuerRef: { name: "selfsigned-issuer" },
            secretName: `barman-cloud-${peer}-tls`,
          });
        }
        expect(objects.some(({ kind }) => kind === "Secret")).toBeFalsy();
      }),
    RENDER_TIMEOUT
  );

  test.effect(
    "renders two CNPG replicas with leader election, soft spread, and one allowed disruption",
    () =>
      Effect.gen(function* cnpgHa() {
        const objects = yield* kustomize(sources.kustomizations.cnpg);
        const manager = (kind: string) =>
          objects.find(
            (object) =>
              object.kind === kind &&
              object.metadata.namespace === "cnpg-system" &&
              object.metadata.name === "cnpg-controller-manager"
          );
        const deployment = manager("Deployment");
        const selector = {
          matchLabels: { "app.kubernetes.io/name": "cloudnative-pg" },
        };
        expect(deployment?.["spec"]).toMatchObject({
          replicas: 2,
          selector,
          template: {
            spec: {
              containers: expect.arrayContaining([
                expect.objectContaining({
                  args: expect.arrayContaining(["--leader-elect"]),
                  name: "manager",
                }),
              ]),
              tolerations: ["not-ready", "unreachable"].map((taint) => ({
                effect: "NoExecute",
                key: `node.kubernetes.io/${taint}`,
                operator: "Exists",
                tolerationSeconds: 30,
              })),
              topologySpreadConstraints: [
                {
                  labelSelector: selector,
                  matchLabelKeys: ["pod-template-hash"],
                  maxSkew: 1,
                  topologyKey: "kubernetes.io/hostname",
                  whenUnsatisfiable: "ScheduleAnyway",
                },
              ],
            },
          },
        });
        expect(manager("PodDisruptionBudget")?.["spec"]).toEqual({
          maxUnavailable: 1,
          selector,
        });
      }),
    RENDER_TIMEOUT
  );

  test.effect(
    "manages nothing deploy/deployer also applies",
    () =>
      Effect.gen(function* noOverlap() {
        const targets = Object.keys(deployerTargets);
        expect(targets).toContain("deploy/console/base");
        const deployed = yield* Effect.forEach(targets, kustomize);
        const owned = new Set(deployed.flat().map(identity));
        const { render } = yield* StackObjects;
        const shared = (yield* render)
          .map(identity)
          .filter((id) => owned.has(id));
        expect(shared).toEqual([]);
      }),
    RENDER_TIMEOUT
  );

  test.effect("resolves a relative path where npm was invoked", () =>
    Effect.sync(() => {
      expect(fromCaller("kubeconfig", "/repo")).toBe("/repo/kubeconfig");
      expect(fromCaller("/home/me/config", "/repo")).toBe("/home/me/config");
    })
  );

  test.effect("keeps the environment from redirecting helm", () =>
    Effect.sync(() => {
      const command = helmCommand(["upgrade"]);
      assert(command._tag === "StandardCommand");
      expect(command.options.extendEnv).toBe(true);
      const env = command.options.env ?? {};
      expect(Object.keys(env)).toContain("HELM_KUBECONTEXT");
      expect(Object.keys(env)).toContain("HELM_KUBEAPISERVER");
      expect(Object.values(env).filter(Boolean)).toEqual([]);
    })
  );

  test.effect("applies namespaces and CRDs before anything else", () =>
    Effect.gen(function* foundationsFirst() {
      const objects = yield* parseObjects(`
apiVersion: apps/v1
kind: Deployment
metadata: { name: operator, namespace: tools }
---
apiVersion: v1
kind: Namespace
metadata: { name: tools }
---
---
apiVersion: apiextensions.k8s.io/v1
kind: CustomResourceDefinition
metadata: { name: things.example.com }
`);
      const { first, rest } = foundations(objects);
      expect(first.map(objectId)).toEqual([
        "Namespace-tools",
        "CustomResourceDefinition-things.example.com",
      ]);
      expect(rest.map(objectId)).toEqual(["Deployment-tools-operator"]);
    })
  );

  test.effect("rejects a document that is not a Kubernetes object", () =>
    Effect.gen(function* rejectsNonObject() {
      const error = yield* Effect.flip(parseObjects("kind: Namespace"));
      expect(error.message).toContain("apiVersion");
    })
  );
});

it.live(
  "polls CRDs until Established and narrows subsequent queries to pending ones",
  () =>
    Effect.gen(function* pollsUntilEstablished() {
      const calls: (readonly string[])[] = [];
      const responses = [
        [
          "a.example.com=",
          "b.example.com=False",
          "c.example.com=True",
          "",
        ].join("\n"),
        ["a.example.com=True", "b.example.com=True", ""].join("\n"),
      ];
      const fakeProcess = Layer.succeed(Process, {
        run: (spec) =>
          Effect.sync(() => {
            calls.push(spec.args);
            return {
              command: spec.command,
              exitCode: 0,
              stderr: "",
              stdout: responses[calls.length - 1] ?? "",
            };
          }),
      });
      const result = yield* waitForCrds({
        crds: ["a.example.com", "b.example.com", "c.example.com"],
        kubeconfig: "/tmp/kc",
        pollIntervalMs: 1,
        timeoutMs: 5000,
      }).pipe(Effect.provide(fakeProcess));
      expect(result).toEqual({ ready: true });
      expect(calls).toHaveLength(2);
      expect(calls[0]?.slice(0, 7)).toEqual([
        "--kubeconfig",
        "/tmp/kc",
        "get",
        "crd",
        "a.example.com",
        "b.example.com",
        "c.example.com",
      ]);
      expect(calls[1]?.slice(0, 6)).toEqual([
        "--kubeconfig",
        "/tmp/kc",
        "get",
        "crd",
        "a.example.com",
        "b.example.com",
      ]);
    })
);

it.live(
  "fails waitForCrds with BootstrapError naming unestablished CRDs on timeout",
  () =>
    Effect.gen(function* timesOutOnPendingCrd() {
      const fakeProcess = Layer.succeed(Process, {
        run: (spec) =>
          Effect.succeed({
            command: spec.command,
            exitCode: 0,
            stderr: "",
            stdout: "proxyclasses.tailscale.com=\n",
          }),
      });
      const error = yield* waitForCrds({
        crds: ["proxyclasses.tailscale.com"],
        kubeconfig: "/tmp/kc",
        pollIntervalMs: 5,
        timeoutMs: 25,
      }).pipe(Effect.provide(fakeProcess), Effect.flip);
      expect(error._tag).toBe("BootstrapError");
      expect(error.message).toContain("proxyclasses.tailscale.com");
    })
);

it.live("fails waitForCrds immediately when kubectl exits non-zero", () =>
  Effect.gen(function* failsOnKubectlExit() {
    let calls = 0;
    const fakeProcess = Layer.succeed(Process, {
      run: (spec) =>
        Effect.sync(() => {
          calls += 1;
          return {
            command: spec.command,
            exitCode: 1,
            stderr: "connection refused",
            stdout: "",
          };
        }),
    });
    const error = yield* waitForCrds({
      crds: ["proxyclasses.tailscale.com"],
      kubeconfig: "/tmp/kc",
      pollIntervalMs: 5,
      timeoutMs: 5000,
    }).pipe(Effect.provide(fakeProcess), Effect.flip);
    expect(error._tag).toBe("ProcessError");
    expect(calls).toBe(1);
  })
);
