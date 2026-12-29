import { constants } from "node:fs";
import { open } from "node:fs/promises";

import { Clock, Config, Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import type { Headers } from "effect/http";

import { callerAuth, isPhotosOwner } from "./auth/caller.ts";
import type { CallerAuth } from "./auth/caller.ts";
import { localIo } from "./local-storage-walker.ts";
import { recoveryFrom } from "./photos-recovery.ts";

const snapshot = Schema.fromJsonString(
  Schema.Struct({
    findings: Schema.Array(
      Schema.Literals(["ready", "pressure", "root", "unverified"])
    ),
    format: Schema.Literal(1),
    media: Schema.NullOr(
      Schema.Struct({
        available_bytes: Schema.Int,
        capacity_bytes: Schema.Int,
      })
    ),
    observed_at: Schema.Int,
  })
);

const unknownCapacity = { state: "unknown" } as const;

export const capacityFrom = (raw: string | null, now: number) => {
  if (raw === null) {
    return unknownCapacity;
  }
  const decoded = Schema.decodeResult(snapshot)(raw);
  if (decoded._tag === "Failure") {
    return unknownCapacity;
  }
  const { media, observed_at: observedAt, findings } = decoded.success;
  if (
    media === null ||
    observedAt <= 0 ||
    observedAt > now ||
    media.capacity_bytes <= 0 ||
    media.available_bytes < 0 ||
    media.available_bytes > media.capacity_bytes ||
    findings.length === 0
  ) {
    return unknownCapacity;
  }
  const pressure = media.available_bytes * 4 < media.capacity_bytes;
  if (
    pressure !== findings.includes("pressure") ||
    (findings.includes("ready") && findings.length !== 1)
  ) {
    return unknownCapacity;
  }
  if (now - observedAt > 900) {
    return { observedAt, state: "stale" } as const;
  }
  return {
    availableBytes: media.available_bytes,
    capacityBytes: media.capacity_bytes,
    observedAt,
    state: pressure ? "pressure" : "available",
  } as const;
};

// The mount contains only the aggregate file. Never accept a browser path.
export const readCapacity = (file: string, limit = 1024) =>
  Effect.acquireUseRelease(
    localIo(() =>
      open(
        file,
        // oxlint-disable-next-line no-bitwise -- open(2) combines flags into one mask.
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
      )
    ),
    (handle) =>
      Effect.gen(function* () {
        if (handle === null) {
          return null;
        }
        const stats = yield* localIo(() => handle.stat());
        if (!stats?.isFile() || stats.size > limit) {
          return null;
        }
        const buffer = Buffer.alloc(limit + 1);
        const result = yield* localIo(() => handle.read(buffer));
        return result?.bytesRead === stats.size
          ? buffer.toString("utf-8", 0, result.bytesRead)
          : null;
      }),
    (handle) => (handle === null ? Effect.void : localIo(() => handle.close()))
  );

const privateHeaders = { "cache-control": "private, no-store" };

// The reserved Photos name is meaningful only on Console's own tailnet.
export const photosTailnet = (
  enabled: boolean,
  host: string | undefined,
  tailnetName = ""
) => {
  if (!enabled) {
    return null;
  }
  const label =
    /^console\.(?<label>[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.ts\.net(?::443)?$/u.exec(
      host ?? ""
    )?.groups?.label;
  return label && (!tailnetName || tailnetName === `${label}.ts.net`)
    ? label
    : null;
};

export const capacityResponse = (
  auth: CallerAuth,
  owner: string,
  headers: Headers.Headers,
  source: Effect.Effect<string | null>,
  recovery: Effect.Effect<string | null>,
  linkEnabled = false,
  tailnetName = ""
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
        ...capacityFrom(raw, now),
        recovery: recoveryFrom(report, now),
        tailnet: photosTailnet(linkEnabled, headers.host, tailnetName),
      },
      {
        headers: privateHeaders,
      }
    );
  });

export const photosCapacityRoute = Layer.unwrap(
  Effect.gen(function* () {
    const auth = yield* callerAuth;
    const owner = yield* Config.String("CONSOLE_PHOTOS_OWNER").pipe(
      Config.withDefault("")
    );
    const linkEnabled = yield* Config.String("CONSOLE_PHOTOS_LINK").pipe(
      Config.withDefault("false")
    );
    const tailnetName = yield* Config.String("CONSOLE_TAILNET_NAME").pipe(
      Config.withDefault("")
    );
    return HttpRouter.use((router) =>
      router.add("GET", "/api/photos/capacity", (request) =>
        capacityResponse(
          auth,
          owner,
          request.headers,
          readCapacity("/run/photos-evidence/disk/disk.json"),
          readCapacity("/run/photos-evidence/recovery/recovery.json", 8192),
          linkEnabled === "true",
          tailnetName
        )
      )
    );
  })
);
