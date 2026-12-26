import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";
import { assert } from "vitest";

import { actionFailure } from "../server/src/action-kube-transport.ts";
import type { Transport } from "../server/src/action-kube-transport.ts";
import { withActionLease } from "../server/src/action-lease.ts";

const Lease = Schema.Struct({
  metadata: Schema.Struct({ resourceVersion: Schema.String }),
  spec: Schema.Struct({
    acquireTime: Schema.optionalKey(Schema.String),
    holderIdentity: Schema.optionalKey(Schema.String),
    leaseDurationSeconds: Schema.optionalKey(Schema.Int),
    renewTime: Schema.optionalKey(Schema.String),
  }),
});
const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Lease));
const fixture = (
  spec: typeof Lease.Type.spec = {},
  { date, race = false }: { date?: string; race?: boolean } = {}
) => {
  let revision = 1;
  let current = spec;
  const writes: (typeof Lease.Type)[] = [];
  const send: Transport = (request) =>
    Effect.gen(function* () {
      assert.equal(
        request.url,
        "/apis/coordination.k8s.io/v1/namespaces/agents/leases/console-actions-storage"
      );
      const response = () =>
        HttpClientResponse.fromWeb(
          request,
          Response.json(
            { metadata: { resourceVersion: String(revision) }, spec: current },
            { headers: date === undefined ? {} : { date } }
          )
        );
      if (request.method === "GET") {
        return response();
      }
      assert.equal(request.method, "PUT");
      if (request.body._tag !== "Uint8Array") {
        return assert.fail("expected Lease JSON");
      }
      const update = yield* decode(
        new TextDecoder().decode(request.body.body)
      ).pipe(Effect.orDie);
      writes.push(update);
      if (race || update.metadata.resourceVersion !== String(revision)) {
        return yield* actionFailure("conflict");
      }
      revision += 1;
      current = update.spec;
      return response();
    });
  return { send, writes };
};

it.effect(
  "holds the Lease across the mutation, rejects another replica, and releases",
  () =>
    Effect.gen(function* () {
      const { send, writes } = fixture();
      const nested = withActionLease(
        send,
        "storage",
        "second",
        Effect.die("must not mutate")
      );
      yield* withActionLease(
        send,
        "storage",
        "first",
        Effect.gen(function* () {
          assert.equal(writes[0]?.spec.holderIdentity, "first");
          assert.equal(writes[0]?.spec.acquireTime, writes[0]?.spec.renewTime);
          assert.match(writes[0]?.spec.renewTime ?? "", /\.\d{6}Z$/u);
          assert.deepEqual(
            yield* Effect.flip(nested),
            actionFailure("conflict")
          );
        })
      );
      assert.deepEqual(
        writes.map(({ metadata }) => metadata.resourceVersion),
        ["1", "2"]
      );
      assert.deepEqual(writes[1]?.spec, {});
    })
);

it.effect(
  "does not mutate when another writer wins the resourceVersion race",
  () =>
    Effect.gen(function* () {
      const { send, writes } = fixture({}, { race: true });
      const result = yield* withActionLease(
        send,
        "storage",
        "first",
        Effect.die("must not mutate")
      ).pipe(Effect.flip);
      assert.deepEqual(result, actionFailure("conflict"));
      assert.lengthOf(writes, 1);
    })
);

it.effect(
  "takes over an expired Lease and releases after a known failure",
  () =>
    Effect.gen(function* () {
      const { send, writes } = fixture({
        holderIdentity: "dead-owner",
        leaseDurationSeconds: 90,
        renewTime: "1969-12-31T23:58:00.000Z",
      });
      const failure = actionFailure("not-eligible");
      assert.deepEqual(
        yield* withActionLease(
          send,
          "storage",
          "replacement",
          Effect.fail(failure)
        ).pipe(Effect.flip),
        failure
      );
      assert.equal(writes[0]?.spec.holderIdentity, "replacement");
      assert.deepEqual(writes[1]?.spec, {});
    })
);

it.effect(
  "uses the API server clock to reject takeover despite an ahead local clock",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(180_000);
      const { send, writes } = fixture(
        {
          holderIdentity: "active-owner",
          leaseDurationSeconds: 90,
          renewTime: "1970-01-01T00:00:00.000Z",
        },
        { date: "Thu, 01 Jan 1970 00:00:30 GMT" }
      );
      const result = yield* withActionLease(
        send,
        "storage",
        "replacement",
        Effect.die("must not mutate")
      ).pipe(Effect.flip);
      assert.deepEqual(result, actionFailure("conflict"));
      assert.isEmpty(writes);
    })
);

it.effect("timestamps acquisitions using the API server clock", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(180_000);
    const { send, writes } = fixture(
      {},
      { date: "Thu, 01 Jan 1970 00:00:30 GMT" }
    );
    yield* withActionLease(send, "storage", "first", Effect.void);
    assert.equal(writes[0]?.spec.acquireTime, "1970-01-01T00:00:30.000000Z");
    assert.equal(writes[0]?.spec.renewTime, "1970-01-01T00:00:30.000000Z");
  })
);

it.effect("lets the Lease expire if the mutation outcome is unknown", () =>
  Effect.gen(function* () {
    const { send, writes } = fixture();
    const failure = actionFailure("unknown-outcome");
    assert.deepEqual(
      yield* withActionLease(
        send,
        "storage",
        "first",
        Effect.fail(failure)
      ).pipe(Effect.flip),
      failure
    );
    assert.lengthOf(writes, 1);
  })
);
