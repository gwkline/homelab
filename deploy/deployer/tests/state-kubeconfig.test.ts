import assert from "node:assert/strict";
import { test } from "node:test";

import { NodeFileSystem } from "@effect/platform-node";
import { Data, Effect } from "effect";
import type { FileSystem } from "effect/FileSystem";

import { stateKubeOptions } from "../src/state.ts";

const run = <A>(program: Effect.Effect<A, never, FileSystem>) =>
  Effect.runPromise(program.pipe(Effect.provide(NodeFileSystem.layer)));

test("in-cluster pass bookkeeping gets its service-account kubeconfig", () =>
  run(
    Effect.gen(function* runTest() {
      const calls: string[] = [];
      const options = yield* stateKubeOptions(
        { KUBERNETES_SERVICE_HOST: "10.0.0.1", KUBERNETES_SERVICE_PORT: "443" },
        (directory) => {
          calls.push(directory);
          return Effect.succeed("/tmp/kubeconfig.json");
        }
      );
      assert.deepEqual(calls, ["/tmp"]);
      assert.deepEqual(options, {
        env: { KUBECONFIG: "/tmp/kubeconfig.json" },
      });
    })
  ));

test("an explicit kubeconfig is inherited without replacing it", () =>
  run(
    Effect.gen(function* runTest() {
      const options = yield* stateKubeOptions(
        {
          KUBECONFIG: "/existing/config",
          KUBERNETES_SERVICE_HOST: "10.0.0.1",
          KUBERNETES_SERVICE_PORT: "443",
        },
        () => {
          throw new Error("must not replace an explicit kubeconfig");
        }
      );
      assert.deepEqual(options, {});
    })
  ));

test("outside the cluster it leaves normal kubectl configuration alone", () =>
  run(
    Effect.gen(function* runTest() {
      const options = yield* stateKubeOptions({}, () => {
        throw new Error("must not create a cluster kubeconfig");
      });
      assert.deepEqual(options, {});
    })
  ));

class TestKubeconfigError extends Data.TaggedError("KubeconfigError")<{
  readonly message: string;
}> {}

test("bookkeeping still degrades when the service-account config fails", () =>
  run(
    Effect.gen(function* runTest() {
      const options = yield* stateKubeOptions(
        { KUBERNETES_SERVICE_HOST: "10.0.0.1", KUBERNETES_SERVICE_PORT: "443" },
        () => Effect.fail(new TestKubeconfigError({ message: "unavailable" }))
      );
      assert.deepEqual(options, {});
    })
  ));
