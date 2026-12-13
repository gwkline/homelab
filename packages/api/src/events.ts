import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";

import { WatchStatus } from "./live.ts";

// Events carry cluster supplied strings. The projection intentionally keeps
// identifiers and reason while omitting messages, source URLs and raw objects.
export const TimelineEvent = Schema.Struct({
  count: Schema.NullOr(Schema.Natural),
  firstObservedAt: Schema.NullOr(Schema.String),
  involvedKind: Schema.String,
  involvedName: Schema.String,
  involvedNamespace: Schema.NullOr(Schema.String),
  involvedUid: Schema.NullOr(Schema.String),
  lastObservedAt: Schema.NullOr(Schema.String),
  namespace: Schema.String,
  reason: Schema.String,
  type: Schema.String,
  uid: Schema.String,
});
export type TimelineEvent = typeof TimelineEvent.Type;

export const EventsWatch = Schema.Struct({
  events: Schema.Array(TimelineEvent),
  lastUpdatedAt: Schema.NullOr(Schema.String),
  since: Schema.NullOr(Schema.String),
  status: WatchStatus,
});
export type EventsWatch = typeof EventsWatch.Type;

export const EventsRpcs = RpcGroup.make(
  Rpc.make("WatchEvents", { stream: true, success: EventsWatch })
);
