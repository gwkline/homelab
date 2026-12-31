// Unknown or failing credential evidence clears only on an event that
// verifiably refers to the same object, before and after the bookmark.
import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { KubernetesLive } from "@homelab/k8s/live";
import { ConfigProvider, Context, Effect, Layer, Schema, Stream } from "effect";
import { FetchHttpClient } from "effect/http";
import { assert } from "vitest";

import { credentialSyncOf, ExternalSecretsState } from "./external-secrets.ts";

const lineJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const TYPES = ["ADDED", "MODIFIED", "DELETED"] as const;

const end = {
  object: {
    metadata: {
      annotations: { "k8s.io/initial-events-end": "true" },
      resourceVersion: "1",
    },
  },
  type: "BOOKMARK",
};
const ready = { conditions: [{ status: "True", type: "Ready" }] };
const held = { name: "secret", namespace: "synthetic", uid: "one" };
const failing = {
  object: {
    metadata: held,
    status: { conditions: [{ status: "False", type: "Ready" }] },
  },
  type: "ADDED",
};
const unknown = {
  object: {
    metadata: { name: "other", namespace: "synthetic", uid: "two" },
    status: { conditions: "broken" },
  },
  type: "ADDED",
};
const anonymous = { object: {}, type: "ADDED" };

// None of these proves it is the failing or the unknown object above.
const strangers: readonly Record<string, unknown>[] = [
  {},
  { uid: "three" },
  { uid: 7 },
  { name: "secret", namespace: "synthetic" },
  { name: "secret", namespace: "synthetic", uid: "" },
  { name: "secret", namespace: "synthetic", uid: 7 },
  { name: "secret", namespace: "synthetic", uid: "three" },
  { name: "secret", uid: "one" },
  { name: "secret", namespace: 7, uid: "one" },
  { name: "renamed", namespace: "synthetic", uid: "one" },
  { namespace: "elsewhere", uid: "one" },
  { name: 7, namespace: "elsewhere", uid: "one" },
  { name: "other", namespace: "synthetic" },
  { name: "other", namespace: "synthetic", uid: "three" },
];

// The counts of every live reading of one watch; a retry gets no answer.
const readings = (lines: readonly unknown[]) =>
  Effect.gen(function* () {
    let requests = 0;
    const respond = (input: unknown) => {
      // The list fails, so only the watch publishes.
      if (!String(input).includes("watch=true")) {
        return Promise.resolve(new Response("{}", { status: 404 }));
      }
      requests += 1;
      const first = requests === 1;
      return Promise.resolve(
        new Response(
          new ReadableStream({
            start: (controller) => {
              for (const line of first ? lines : []) {
                controller.enqueue(
                  new TextEncoder().encode(`${lineJson(line)}\n`)
                );
              }
            },
          })
        )
      );
    };
    const context = yield* Layer.build(
      ExternalSecretsState.layer.pipe(
        Layer.provide(
          KubernetesLive.pipe(
            Layer.provide([
              FetchHttpClient.layer,
              NodeFileSystem.layer,
              ConfigProvider.layer(
                ConfigProvider.fromEnvRecord({
                  CONSOLE_K8S_BASE: "http://fixture",
                  CONSOLE_K8S_TOKEN: "synthetic",
                })
              ),
            ])
          )
        )
      )
    ).pipe(Effect.provideService(FetchHttpClient.Fetch, respond));
    const seen: { failing: number; unknown: number }[] = [];
    yield* Context.get(context, ExternalSecretsState).changes.pipe(
      Stream.filter(({ secrets }) => secrets.status === "live"),
      Stream.runForEach((state) =>
        Effect.sync(() => {
          seen.push(credentialSyncOf(state));
        })
      ),
      Effect.timeoutOption("300 millis")
    );
    return seen;
  });

const cleared = (
  seen: readonly { failing: number; unknown: number }[],
  atLeast: number
) =>
  seen.some((counts) => counts.failing < 1 || counts.unknown < atLeast) ||
  undefined;

it.live("an unproven event never clears evidence", () =>
  Effect.gen(function* () {
    const cases = strangers.flatMap((metadata) =>
      TYPES.flatMap((type) =>
        [null, ready].map((status) => ({
          object: status ? { metadata, status } : { metadata },
          type,
        }))
      )
    );
    const clearedBy = yield* Effect.forEach(
      cases,
      (event) =>
        Effect.gen(function* () {
          const before = yield* readings([failing, unknown, event, end]);
          const after = yield* readings([failing, unknown, end, event]);
          // An addition of a stranger may stand beside the two.
          return cleared(before, 1) || cleared(after, 1)
            ? `${event.type} ${lineJson(event.object)}`
            : null;
        }),
      { concurrency: "unbounded" }
    );
    assert.deepEqual(
      clearedBy.filter((found) => found !== null),
      []
    );
  })
);

it.live("a delete that names nothing removes no unknown row", () =>
  Effect.gen(function* () {
    for (const object of [{}, { metadata: {} }, { metadata: { name: 7 } }]) {
      const seen = yield* readings([
        failing,
        unknown,
        end,
        anonymous,
        { object, type: "DELETED" },
      ]);
      assert.strictEqual(seen.at(-1)?.unknown, 2);
    }
  })
);

const broken = { status: "False", type: "Ready" };
const good = { status: "True", type: "Ready" };
const secret = (
  type: string,
  metadata: Record<string, unknown>,
  condition = good
) => ({ object: { metadata, status: { conditions: [condition] } }, type });

it.live("an empty name identifies no object", () =>
  Effect.gen(function* () {
    const nameless = { name: "", namespace: "synthetic" };
    for (const type of ["ADDED", "MODIFIED"]) {
      const seen = yield* readings([
        end,
        secret("ADDED", { ...nameless, uid: "one" }, broken),
        secret(type, { ...nameless, uid: "three" }),
      ]);
      // The first reading precedes the failure.
      assert.deepEqual(
        seen.slice(1).filter((counts) => counts.failing + counts.unknown < 1),
        []
      );
    }
  })
);

it.live("a delete without a uid proves nothing about its name", () =>
  Effect.gen(function* () {
    const bare = { name: "secret", namespace: "synthetic", uid: "" };
    const added = secret("ADDED", bare, broken);
    const deleted = secret("DELETED", bare);
    const before = yield* readings([added, deleted, end]);
    assert.deepEqual(before, []);
    const after = yield* readings([
      added,
      end,
      deleted,
      secret("ADDED", { ...bare, uid: "three" }),
    ]);
    assert.deepEqual(
      after.filter((counts) => counts.failing < 1),
      []
    );
  })
);

it.live("a nameless delete from another namespace keeps the unknown row", () =>
  Effect.gen(function* () {
    const at = (namespace: string, type: string) => ({
      object: { metadata: { namespace, uid: "u" } },
      type,
    });
    const seen = yield* readings([
      at("one", "ADDED"),
      end,
      at("two", "DELETED"),
    ]);
    assert.deepEqual(
      seen.filter((counts) => counts.unknown < 1),
      []
    );
  })
);
