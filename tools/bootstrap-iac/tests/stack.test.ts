import { NodeServices } from "@effect/platform-node";
import { assert, expect, layer } from "@effect/vitest";
import { ProcessLive } from "@homelab/process/live";
import { Context, Effect, Layer } from "effect";

import { deployerTargets } from "../../apps-iac/src/deployer-boundary.ts";
import { helmCommand } from "../src/actions.ts";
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
    kustomize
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
