import { layer as nodeFileSystem } from "@effect/platform-node/NodeFileSystem";
import { expect, it } from "@effect/vitest";
import { Effect, Redacted } from "effect";

import { fakeSpawner } from "../../bootstrap-iac/tests/fake-spawner.ts";
import { withKindPostgres } from "../src/verify-deployer-pg.ts";

const cluster = "deployer-pg-test";
const forward = "port-forward --address 127.0.0.1 service/postgres :5432";
const wait = "wait --for=condition=Ready pod/postgres --timeout=180s";
const deleteCluster = `delete cluster --name ${cluster}`;
const ready = "Forwarding from 127.0.0.1:41357 -> 5432\n";

const run = (output: string, failWait = false) =>
  Effect.gen(function* () {
    const calls: string[] = [];
    const spawner = fakeSpawner(({ args, command, options }, input) => {
      const kubeconfig = options.env?.["KUBECONFIG"];
      expect(kubeconfig).toMatch(/deployer-pg-.*\/kubeconfig$/u);
      const explicitConfig = args.indexOf("--kubeconfig");
      if (explicitConfig !== -1) {
        expect(args[explicitConfig + 1]).toBe(kubeconfig);
      }
      if (command === "kubectl" && input !== undefined) {
        expect(input).toContain('"kind":"Pod"');
        expect(input).toContain('"kind":"Service"');
      }
      const call = (
        command === "kubectl" && explicitConfig === 0 ? args.slice(4) : args
      ).join(" ");
      calls.push(call);
      return {
        code: failWait && call === wait ? 1 : 0,
        output: call === forward ? output : "",
      };
    });
    const result = yield* withKindPostgres(cluster, (kind, url) =>
      Effect.sync(() => {
        expect(kind.kubeconfig).toBe(kind.env["KUBECONFIG"]);
        calls.push("use");
        return Redacted.value(url);
      })
    ).pipe(Effect.provide([spawner, nodeFileSystem]), Effect.result);
    return { calls, result };
  });

it.effect(
  "uses only the scratch kubeconfig and forwards Postgres on a random loopback port",
  () =>
    Effect.gen(function* () {
      const { calls, result } = yield* run(ready);
      expect(result._tag).toBe("Success");
      if (result._tag === "Success") {
        expect(result.success).toBe(
          "postgresql://postgres@127.0.0.1:41357/postgres?sslmode=disable"
        );
      }
      expect(calls[0]).toContain(
        `create cluster --name ${cluster} --kubeconfig`
      );
      expect(calls.slice(1)).toEqual([
        "apply -f -",
        wait,
        forward,
        "use",
        deleteCluster,
      ]);
    })
);

it.effect(
  "deletes Kind and skips the scenario when the forward emits no readiness line",
  () =>
    Effect.gen(function* () {
      const { calls, result } = yield* run("");
      expect(result._tag).toBe("Failure");
      expect(calls.slice(1)).toEqual([
        "apply -f -",
        wait,
        forward,
        "get pods -A",
        deleteCluster,
      ]);
    })
);

it.effect(
  "deletes Kind without forwarding when Postgres fails to become ready",
  () =>
    Effect.gen(function* () {
      const { calls, result } = yield* run(ready, true);
      expect(result._tag).toBe("Failure");
      expect(calls.slice(1)).toEqual([
        "apply -f -",
        wait,
        "get pods -A",
        deleteCluster,
      ]);
    })
);
