import { PhotosImportStatus, photosOperationsPath } from "@homelab/api/photos";
import type { PhotosOperations } from "@homelab/api/photos";
import { Clock, Config, Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import type { Headers } from "effect/http";

import { callerAuth, isPhotosOwner } from "./auth/caller.ts";
import type { CallerAuth } from "./auth/caller.ts";
import { readCapacity } from "./photos-capacity.ts";
import { recoveryFrom } from "./photos-recovery.ts";

const strict = { onExcessProperty: "error" } as const;
const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const envelope = Schema.decodeUnknownResult(
  Schema.fromJsonString(
    Schema.Struct({
      format: Schema.Literal(1),
      import_progress: Schema.optionalKey(Schema.Unknown),
      preview_backlog: Schema.optionalKey(Schema.Unknown),
    })
  ),
  strict
);
const preview = Schema.decodeUnknownResult(
  Schema.Struct({
    active: count,
    failed: count,
    observed_at: Schema.Int,
    waiting: count,
  }),
  strict
);
const progress = Schema.decodeUnknownResult(
  Schema.Struct({
    completed: count,
    failed: count,
    observed_at: Schema.Int,
    status: PhotosImportStatus,
    total: count,
  }),
  strict
);
const unknown = { state: "unknown" } as const;
const observation = <A>(value: A, observedAt: number, now: number) => {
  if (observedAt <= 0 || observedAt > now) {
    return unknown;
  }
  return now - observedAt > 900
    ? ({ observedAt, state: "stale" } as const)
    : ({ ...value, observedAt, state: "reported" } as const);
};
const previewFrom = (raw: unknown, now: number) => {
  const result = preview(raw);
  if (result._tag === "Failure") {
    return unknown;
  }
  const { active, failed, observed_at, waiting } = result.success;
  return observation({ active, failed, waiting }, observed_at, now);
};
const importFrom = (raw: unknown, now: number) => {
  const result = progress(raw);
  if (result._tag === "Failure") {
    return unknown;
  }
  const { completed, failed, observed_at, status, total } = result.success;
  return completed > total
    ? unknown
    : observation({ completed, failed, status, total }, observed_at, now);
};

export const operationsFrom = (
  raw: string | null,
  now: number
): Omit<PhotosOperations, "recovery"> => {
  const result = envelope(raw);
  return result._tag === "Failure"
    ? { importProgress: unknown, previewBacklog: unknown }
    : {
        importProgress: importFrom(result.success.import_progress, now),
        previewBacklog: previewFrom(result.success.preview_backlog, now),
      };
};

const privateHeaders = { "cache-control": "private, no-store" };

export const operationsResponse = (
  auth: CallerAuth,
  owner: string,
  headers: Headers.Headers,
  source: Effect.Effect<string | null>,
  recovery: Effect.Effect<string | null>
) =>
  Effect.gen(function* () {
    if (!(yield* isPhotosOwner(auth, headers, owner))) {
      return HttpServerResponse.jsonUnsafe(
        { state: "denied" },
        { headers: privateHeaders, status: 403 }
      );
    }
    const raw = yield* source;
    const report = yield* recovery;
    const now = Math.floor((yield* Clock.currentTimeMillis) / 1000);
    return HttpServerResponse.jsonUnsafe(
      {
        ...operationsFrom(raw, now),
        recovery: recoveryFrom(report, now),
      } satisfies PhotosOperations,
      { headers: privateHeaders }
    );
  });

export const photosOperationsRoute = Layer.unwrap(
  Effect.gen(function* () {
    const auth = yield* callerAuth;
    const owner = yield* Config.String("CONSOLE_PHOTOS_OWNER").pipe(
      Config.withDefault("")
    );
    return HttpRouter.use((router) =>
      router.add("GET", photosOperationsPath, (request) =>
        operationsResponse(
          auth,
          owner,
          request.headers,
          readCapacity("/run/photos-evidence/operations/operations.json", 8192),
          readCapacity("/run/photos-evidence/recovery/recovery.json", 8192)
        )
      )
    );
  })
);
