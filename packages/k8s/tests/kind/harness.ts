// The shared harness: the live boundary pointed at this suite's own server,
// and the one test shape every kind uses. The base URL is set explicitly,
// so the session can never reach a cluster the caller's environment happens
// to name.
import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer, Stream } from "effect";
import { FetchHttpClient } from "effect/http";
import { assert } from "vitest";

import { Kubernetes } from "../../src/kubernetes.ts";
import { KubernetesLive } from "../../src/live.ts";
import type { KindSpec } from "../../src/registry.ts";
import { confirmed } from "../confirmed.ts";
import { startKindApi } from "./api-server.ts";

const session = (port: number) =>
  KubernetesLive.pipe(
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(NodeFileSystem.layer),
    Layer.provide(
      Layer.succeed(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromEnvRecord({
          CONSOLE_K8S_BASE: `http://127.0.0.1:${port}`,
        })
      )
    )
  );

interface Walked<A> {
  readonly deleted: A;
  readonly modified: A;
  readonly sync: readonly A[];
}

// One kind's whole story over the socket: the list becomes SYNC, then the
// server's modify and delete arrive as the typed events the fold consumes.
const walkKind = <A>(spec: KindSpec<A>, item: unknown) =>
  Effect.gen(function* () {
    const api = yield* startKindApi(new Map([[spec.path, [item]]]));
    const kubernetes = yield* Effect.provide(Kubernetes, session(api.port));
    const collected = yield* Stream.runCollect(
      Stream.take(confirmed(kubernetes.watchKind(spec)), 3)
    );
    const [sync, modified, deleted] = [...collected];
    if (sync === undefined || sync.type !== "SYNC") {
      return yield* Effect.die(
        new Error(`the ${spec.name} watch did not start with a snapshot`)
      );
    }
    if (modified === undefined || modified.type !== "MODIFIED") {
      return yield* Effect.die(
        new Error(`the ${spec.name} watch did not deliver the modify`)
      );
    }
    if (deleted === undefined || deleted.type !== "DELETED") {
      return yield* Effect.die(
        new Error(`the ${spec.name} watch did not deliver the delete`)
      );
    }
    return {
      deleted: deleted.value,
      modified: modified.value,
      sync: sync.values,
    } satisfies Walked<A>;
  });

// The suite's test shape: a kind's fixture decodes identically on the
// snapshot and on both live events, and the case's own assertion pins the
// projection the pages read. A kind whose decoder stops running over the
// watch fails here, not three pages downstream.
export const itKind = <A>(
  title: string,
  spec: KindSpec<A>,
  item: unknown,
  check: (value: A) => void
): void => {
  it.live(title, () =>
    Effect.gen(function* () {
      const walked = yield* walkKind(spec, item);
      const [first] = walked.sync;
      if (first === undefined) {
        return yield* Effect.die(
          new Error(`the ${spec.name} snapshot was empty`)
        );
      }
      assert.equal(walked.sync.length, 1);
      check(first);
      assert.deepEqual(walked.modified, first);
      assert.deepEqual(walked.deleted, first);
    })
  );
};
