import { Providers } from "@alchemy.run/kubernetes";
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { ProcessLive } from "@homelab/process/live";
import { collection } from "alchemy/Provider";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import { Stack } from "alchemy/Stack";
import { Effect, Layer } from "effect";

import { objectId } from "../src/objects.ts";
import type { KubeObject } from "../src/objects.ts";
import { applyBatches, apps, renderApps } from "../src/stack.ts";

it.effect(
  "retains every resource in the full Alchemy app stack under an outer destroy policy",
  () =>
    Effect.gen(function* retainFullStack() {
      const options = { includeDeployerTargets: true, includeExtras: true };
      const stack = Stack.of({
        actions: {},
        bindings: {},
        name: "homelab-apps",
        resources: {},
        stage: "test",
      });
      yield* apps({ auth: { kind: "kubeconfig" } }, options).pipe(
        RemovalPolicy.destroy(),
        Effect.provideServiceEffect(Providers, collection([])),
        Effect.provideService(Stack, stack)
      );
      const ids = (yield* renderApps(options)).flat().map(objectId).toSorted();
      expect(ids).toEqual(
        expect.arrayContaining([
          "postgresql.cnpg.io:Cluster:database:pg-primary",
          ":PersistentVolumeClaim:database:pg-backup",
          "batch:CronJob:database:pg-backup",
          "batch:CronJob:database:pg-backup-cleanup",
          "batch:CronJob:database:pg-restore-drill",
        ])
      );
      expect(Object.keys(stack.resources).toSorted()).toEqual(ids);
      for (const id of ids) {
        expect(stack.resources[id]?.RemovalPolicy, id).toBe("retain");
      }
    }).pipe(
      Effect.provide(Layer.provideMerge(ProcessLive, NodeServices.layer))
    ),
  60_000
);

const namespace = (name: string): KubeObject => ({
  apiVersion: "v1",
  kind: "Namespace",
  metadata: { name },
});

const deployment = (name: string): KubeObject => ({
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: { name, namespace: name },
});

it("batches namespaces before workloads even when modules are reordered or empty", () => {
  const a = namespace("first");
  const b = namespace("second");
  const first = deployment("first");
  const second = deployment("second");
  for (const modules of [
    [[second, a], [], [first, b]],
    [[first, b], [second, a], []],
    [[second], [first], [b], [a]],
    [[first], [a, second], [b]],
    [[], [], []],
  ]) {
    const objects = modules.flat();
    const [foundations = [], ...rest] = applyBatches(modules);
    expect(foundations).toEqual(
      objects.filter(({ kind }) => kind === "Namespace")
    );
    expect(rest).toEqual(
      modules
        .map((module) => module.filter(({ kind }) => kind !== "Namespace"))
        .filter((module) => module.length > 0)
    );
  }
});
