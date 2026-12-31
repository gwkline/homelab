// The Event kind in one file: the core/v1 object as the API sends it, the
// decode into the domain timeline entry, and the spec the registry serves
// through the generic list-and-watch. A kind never opens a connection.
import type { Event } from "@homelab/domain/event";
import { Event as EventSchema, EventType } from "@homelab/domain/event";
import { Effect, Schema } from "effect";

import { kubernetesError } from "../errors.ts";
import type { KubernetesError } from "../errors.ts";
import type { KindSpec } from "../registry.ts";
import { registerKind } from "../registry.ts";

// An Event as the API sends it, reduced to what the timeline reads. count is
// omitempty until the API aggregates an occurrence, and the timestamps are
// optional because a metav1.Time zero value marshals as null; both stay
// absent rather than becoming an invented count or time. message is omitempty
// too: kube-proxy's "Starting" event has none, and one object that does not
// decode keeps the whole feed from going live. metadata, the involved
// object's identity, reason and type are required, so a stripped object is
// malformed rather than an empty event.
const EventJson = Schema.Struct({
  count: Schema.optional(Schema.Natural),
  eventTime: Schema.optional(Schema.NullOr(Schema.String)),
  firstTimestamp: Schema.optional(Schema.NullOr(Schema.String)),
  involvedObject: Schema.Struct({
    kind: Schema.String,
    name: Schema.String,
    // Absent for a cluster-scoped object such as a Node or a
    // PersistentVolume; the projection keeps that absence as null.
    namespace: Schema.optional(Schema.NullOr(Schema.String)),
    uid: Schema.optional(Schema.NullOr(Schema.String)),
  }),
  lastTimestamp: Schema.optional(Schema.NullOr(Schema.String)),
  message: Schema.optional(Schema.String),
  metadata: Schema.Struct({
    creationTimestamp: Schema.String,
    name: Schema.String,
    namespace: Schema.String,
  }),
  reason: Schema.String,
  reportingComponent: Schema.optional(Schema.String),
  series: Schema.optional(
    Schema.Struct({
      count: Schema.optional(Schema.Natural),
      lastObservedTime: Schema.optional(Schema.NullOr(Schema.String)),
    })
  ),
  // Older objects carry the reporter under source.component; newer ones carry
  // reportingComponent. Either is the same reading, and neither is invented.
  source: Schema.optional(
    Schema.Struct({ component: Schema.optional(Schema.String) })
  ),
  type: EventType,
});

type ApiEvent = typeof EventJson.Type;

// The API's empty string means the field is unset, exactly like its absence;
// a timestamp or reporter that is not there is null, never a blank string.
const presentOrNull = (value: string | null | undefined): string | null =>
  value === undefined || value === null || value === "" ? null : value;

// The pure projection from the decoded API object to the domain timeline
// entry. A count the API has not aggregated stays absent, while both
// observation times stand on their own because an event may report only one.
const eventFromJson = (json: ApiEvent): Event => ({
  ...((json.series?.count ?? json.count) === undefined
    ? {}
    : { count: json.series?.count ?? json.count }),
  created: json.metadata.creationTimestamp,
  firstSeen: presentOrNull(json.firstTimestamp),
  involvedObject: {
    kind: json.involvedObject.kind,
    name: json.involvedObject.name,
    namespace: presentOrNull(json.involvedObject.namespace),
    uid: presentOrNull(json.involvedObject.uid),
  },
  lastSeen: presentOrNull(
    json.series?.lastObservedTime ?? json.eventTime ?? json.lastTimestamp
  ),
  message: json.message ?? "",
  name: json.metadata.name,
  namespace: json.metadata.namespace,
  reason: json.reason,
  reportingComponent: presentOrNull(
    json.reportingComponent ?? json.source?.component
  ),
  type: json.type,
});

// The boundary decode: the API contract first, then the domain schema, so an
// impossible reading becomes a typed failure instead of a value the timeline
// would have to distrust.
export const decodeEvent = (
  json: unknown
): Effect.Effect<Event, KubernetesError> =>
  Effect.flatMap(
    Schema.decodeUnknownEffect(EventJson)(json).pipe(
      Effect.mapError(() =>
        kubernetesError(
          "decode",
          "an event object did not match the API contract"
        )
      )
    ),
    (api) =>
      Schema.decodeEffect(EventSchema)(eventFromJson(api)).pipe(
        Effect.mapError(() =>
          kubernetesError(
            "decode",
            "an event object carried a reading the domain cannot represent"
          )
        )
      )
  );

// Events live under core/v1 and are listed across every namespace, matching
// the cluster-wide watch the other kinds use.
export const eventSpec: KindSpec<Event> = {
  decode: decodeEvent,
  name: "events",
  path: "/api/v1/events",
};

registerKind(eventSpec);
