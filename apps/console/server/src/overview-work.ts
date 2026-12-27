import type { EvictionCause, WorkCapacity } from "@homelab/api/overview";
import { parseMemoryQuantity } from "@homelab/domain/quantity";
import { Schema } from "effect";

import { iso, Metadata, optional, Strings, Text } from "./overview-kube.ts";

const gib = 1024 ** 3;

export const StatefulSets = Schema.Array(
  Schema.Struct({
    metadata: Metadata,
    spec: Schema.Struct({
      template: Schema.Struct({
        spec: Schema.Struct({
          containers: Schema.Array(
            Schema.Struct({
              env: optional(
                Schema.Array(
                  Schema.Struct({ name: Text, value: optional(Text) })
                )
              ),
              name: Text,
              resources: optional(Schema.Struct({ limits: optional(Strings) })),
            })
          ),
        }),
      }),
    }),
  })
);
export const Pods = Schema.Array(
  Schema.Struct({
    metadata: Metadata,
    status: optional(
      Schema.Struct({
        message: optional(Text),
        reason: optional(Text),
        startTime: optional(Text),
      })
    ),
  })
);
export const Events = Schema.Array(
  Schema.Struct({
    involvedObject: Schema.Struct({ name: optional(Text) }),
    lastTimestamp: optional(Schema.NullOr(Text)),
    message: optional(Text),
  })
);

const workName = "work-t3code";

export const evictionCause = (message: string): EvictionCause => {
  if (/ephemeral/iu.test(message) && /exceed|limit/iu.test(message)) {
    return "local-storage-limit";
  }
  if (/DiskPressure|low on resource: ephemeral-storage/iu.test(message)) {
    return "node-disk-pressure";
  }
  return /memory/iu.test(message) ? "node-memory-pressure" : "other";
};

const lastEviction = (
  pods: typeof Pods.Type | null,
  events: typeof Events.Type | null
): WorkCapacity["eviction"] => {
  const seen = [
    ...(pods ?? []).flatMap(({ metadata, status }) =>
      metadata.name.startsWith(`${workName}-`) && status?.reason === "Evicted"
        ? [{ at: status.startTime, message: status.message ?? "" }]
        : []
    ),
    ...(events ?? []).flatMap(({ involvedObject, lastTimestamp, message }) =>
      involvedObject.name === `${workName}-0`
        ? [{ at: lastTimestamp ?? undefined, message: message ?? "" }]
        : []
    ),
  ].toSorted((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
  const [latest] = seen;
  return latest
    ? { at: latest.at ?? null, cause: evictionCause(latest.message) }
    : null;
};

export interface DiskSamples {
  readonly available: readonly {
    readonly labels: Readonly<Record<string, string>>;
    readonly value: number;
  }[];
  readonly observedAt: readonly { readonly value: number }[];
  readonly ephemeralUsed: readonly { readonly value: number }[];
}

export const workFrom = (
  samples: DiskSamples | null,
  statefulSets: typeof StatefulSets.Type | null,
  pods: typeof Pods.Type | null,
  events: typeof Events.Type | null
): WorkCapacity => {
  const container = statefulSets
    ?.find((set) => set.metadata.name === workName)
    ?.spec.template.spec.containers.find((item) => item.name === workName);
  const threshold = (name: string) => {
    const value = Number(
      container?.env?.find((item) => item.name === name)?.value
    );
    return value > 0 ? value * gib : null;
  };
  const limit = container?.resources?.limits?.["ephemeral-storage"];
  // Co-located claims report one filesystem; take one reading, never a sum.
  const available = samples?.available.map((sample) => sample.value) ?? [];
  const observed = samples?.observedAt.map((sample) => sample.value) ?? [];
  return {
    buildStartBytes: threshold("WORK_GUARD_START_GIB"),
    buildStopBytes: threshold("WORK_GUARD_STOP_GIB"),
    ephemeralLimitBytes:
      limit === undefined ? null : (parseMemoryQuantity(limit) ?? null),
    ephemeralUsedBytes: samples?.ephemeralUsed[0]?.value ?? null,
    eviction: lastEviction(pods, events),
    evictionChecked: pods !== null && events !== null,
    sharedAvailableBytes: available.length ? Math.min(...available) : null,
    sharedObservedAt: observed.length
      ? iso(Math.min(...observed) * 1000)
      : null,
  };
};
