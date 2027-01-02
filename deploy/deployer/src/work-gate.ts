import { isDeepStrictEqual } from "node:util";

import { DateTime, Effect, Schema } from "effect";

import {
  command,
  isAnotherObject,
  isRequestedObject,
  rolloutTemplate,
} from "./shared.ts";

export const workNamespace = "work";
export const workStatefulSet = "statefulset/work-t3code";
export const windowAnnotation =
  "deployer.homelab/work-t3code-maintenance-window";
const consumedAnnotation = "deployer.homelab/work-t3code-maintenance-consumed";
const queue = ["-n", "agents", "configmap", "deployer-rollback"];
const timeout = "--request-timeout=10s";

const nonblank = Schema.String.check(Schema.isTrimmed(), Schema.isNonEmpty());
const Window = Schema.fromJsonString(
  Schema.Struct({
    breakGlass: Schema.optionalKey(Schema.Boolean),
    expiresAt: Schema.String,
    id: nonblank,
    reason: Schema.optionalKey(nonblank),
    startsAt: Schema.String,
  })
);
const decodeWindow = Schema.decodeUnknownOption(Window, {
  onExcessProperty: "error",
});
const decodeIds = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(nonblank))
);
const encodeIds = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Array(nonblank))
);
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Json));
const decodeQueue = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      metadata: Schema.Struct({
        annotations: Schema.Record(Schema.String, Schema.String),
        resourceVersion: nonblank,
      }),
    })
  )
);

export const notWorkQueue =
  "Kubernetes returned something other than the rollback queue; changing nothing more";
export const isWorkQueue = (input: string) =>
  isRequestedObject(input, "v1", "ConfigMap", "agents", "deployer-rollback");
export const isAnotherQueue = (input: string) =>
  isAnotherObject(input, "v1", "ConfigMap", "agents", "deployer-rollback");

const utcMillis = (iso: string) => {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/u.test(iso)) {
    return Number.NaN;
  }
  const millis = Date.parse(iso);
  return Number.isFinite(millis) &&
    new Date(millis).toISOString().slice(0, 19) === iso.slice(0, 19)
    ? millis
    : Number.NaN;
};

export const openWindow = (raw: string | undefined, now: number) => {
  const decoded = decodeWindow(raw);
  if (decoded._tag === "None") {
    return;
  }
  const { breakGlass, expiresAt, id, reason, startsAt } = decoded.value;
  const start = utcMillis(startsAt);
  const end = utcMillis(expiresAt);
  const maxHours = breakGlass ? 1 : 4;
  return start <= now &&
    now < end &&
    end - start <= maxHours * 60 * 60 * 1000 &&
    (!breakGlass || reason !== undefined)
    ? { end, id }
    : undefined;
};

const decodeWork = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      apiVersion: Schema.Literal("apps/v1"),
      kind: Schema.Literal("StatefulSet"),
      metadata: Schema.Struct({
        annotations: Schema.optionalKey(
          Schema.Record(Schema.String, Schema.String)
        ),
        name: Schema.Literal("work-t3code"),
        namespace: Schema.Literal(workNamespace),
      }),
      spec: Schema.JsonObject,
    })
  )
);
const podSpec = Schema.decodeUnknownOption(
  Schema.Struct({ containers: Schema.NonEmptyArray(Schema.JsonObject) })
);
const workTemplate = Effect.fnUntraced(function* workTemplate(input: string) {
  const { metadata, spec } = yield* decodeWork(input);
  const template = yield* rolloutTemplate(spec);
  return template &&
    "spec" in template &&
    podSpec(template.spec)._tag === "Some"
    ? {
        revision: metadata.annotations?.["deployer.homelab/revision"],
        template,
      }
    : undefined;
});

export const unchangedWork = Effect.fnUntraced(
  function* unchangedWork(live: string, projected: string) {
    const current = yield* workTemplate(live);
    const desired = yield* workTemplate(projected);
    return current &&
      desired &&
      isDeepStrictEqual(current.template, desired.template)
      ? current
      : null;
  },
  Effect.orElseSucceed(() => null)
);

type CommandOptions = NonNullable<Parameters<typeof command>[2]>;

export const readWorkQueue = (options: CommandOptions = {}) =>
  command(
    "kubectl",
    [...queue.slice(0, 2), "get", ...queue.slice(2), "-o", "json", timeout],
    options
  );

// Claim before the first mutation. The resourceVersion makes a concurrent
// claim, queue edit or window revocation fail rather than reuse an approval.
export const claimWorkWindow = Effect.fnUntraced(function* claimWorkWindow(
  input: string,
  options: CommandOptions = {}
) {
  const decoded = decodeQueue(input);
  if (decoded._tag === "None") {
    return;
  }
  const { annotations, resourceVersion } = decoded.value.metadata;
  const ids = decodeIds(annotations[consumedAnnotation] ?? "[]");
  const now = DateTime.toEpochMillis(yield* DateTime.now);
  const window = openWindow(annotations[windowAnnotation], now);
  if (!window || ids._tag === "None" || ids.value.includes(window.id)) {
    return;
  }
  const patch = yield* encodeJson({
    metadata: {
      annotations: {
        [consumedAnnotation]: yield* encodeIds([...ids.value, window.id]),
      },
      resourceVersion,
    },
  });
  const result = yield* command(
    "kubectl",
    [
      ...queue.slice(0, 2),
      "patch",
      ...queue.slice(2),
      "--type=merge",
      "-p",
      patch,
      "-o",
      "json",
      timeout,
    ],
    options
  );
  return result.exitCode === 0
    ? { end: window.end, queue: result.stdout }
    : undefined;
});
