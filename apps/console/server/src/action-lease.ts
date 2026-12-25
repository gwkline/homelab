import { DateTime, Effect, Option, Schema } from "effect";
import { HttpClientRequest } from "effect/http";

import { actionFailure, RecordJson } from "./action-kube-transport.ts";
import type { Transport } from "./action-kube-transport.ts";

const leaseDurationSeconds = 90;
const Lease = Schema.Struct({
  metadata: Schema.StructWithRest(
    Schema.Struct({ resourceVersion: Schema.String }),
    [RecordJson]
  ),
  spec: Schema.optionalKey(
    Schema.Struct({
      holderIdentity: Schema.optionalKey(Schema.String),
      leaseDurationSeconds: Schema.optionalKey(
        Schema.Int.check(Schema.isGreaterThan(0))
      ),
      renewTime: Schema.optionalKey(Schema.String),
    })
  ),
});
type Lease = typeof Lease.Type;

const readLease = Effect.fnUntraced(function* (send: Transport, path: string) {
  const response = yield* send(HttpClientRequest.get(path));
  const serverTime = DateTime.make(response.headers.date ?? "");
  const now = Option.isSome(serverTime)
    ? serverTime.value
    : yield* DateTime.now;
  const lease = yield* response.json.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Lease)),
    Effect.mapError(() => actionFailure("unavailable"))
  );
  return { lease, now };
});

const writeLease = (
  send: Transport,
  path: string,
  lease: Lease,
  spec: object
) =>
  HttpClientRequest.put(path).pipe(
    HttpClientRequest.bodyJsonUnsafe({
      apiVersion: "coordination.k8s.io/v1",
      kind: "Lease",
      metadata: lease.metadata,
      spec,
    }),
    send,
    Effect.asVoid
  );

export const withActionLease = <A, R>(
  send: Transport,
  group: "deployer" | "storage",
  holderIdentity: string,
  mutation: Effect.Effect<A, ReturnType<typeof actionFailure>, R>
) => {
  const path = `/apis/coordination.k8s.io/v1/namespaces/agents/leases/console-actions-${group}`;
  const acquire = Effect.gen(function* () {
    const { lease, now } = yield* readLease(send, path);
    const { spec } = lease;
    if (spec?.holderIdentity) {
      const renewed = DateTime.make(spec.renewTime ?? "");
      if (Option.isNone(renewed) || spec.leaseDurationSeconds === undefined) {
        return yield* actionFailure("unavailable");
      }
      if (
        DateTime.toEpochMillis(now) <
        DateTime.toEpochMillis(renewed.value) + spec.leaseDurationSeconds * 1000
      ) {
        return yield* actionFailure("conflict");
      }
    }
    const timestamp = DateTime.formatIso(now).replace(/Z$/u, "000Z");
    yield* writeLease(send, path, lease, {
      acquireTime: timestamp,
      holderIdentity,
      leaseDurationSeconds,
      renewTime: timestamp,
    }).pipe(
      Effect.mapError((error) =>
        error.code === "unknown-outcome" ? actionFailure("unavailable") : error
      )
    );
  });
  const release = Effect.gen(function* () {
    const { lease } = yield* readLease(send, path);
    if (lease.spec?.holderIdentity === holderIdentity) {
      yield* writeLease(send, path, lease, {});
    }
  }).pipe(
    Effect.ignore({
      log: "Warn",
      message: `Console ${group} action Lease release failed`,
    })
  );
  return Effect.gen(function* () {
    yield* acquire;
    const result = yield* mutation.pipe(
      Effect.timeoutOrElse({
        duration: "60 seconds",
        orElse: () => Effect.fail(actionFailure("unknown-outcome")),
      }),
      Effect.result
    );
    if (result._tag === "Failure") {
      if (result.failure.code !== "unknown-outcome") {
        yield* release;
      }
      return yield* result.failure;
    }
    yield* release;
    return result.success;
  }).pipe(Effect.uninterruptible);
};
