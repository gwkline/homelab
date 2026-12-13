import { Schema } from "effect";

// Kubernetes classifies every event as Normal or Warning. That is the only
// severity the API defines, so it is the closed set the timeline colours
// and filters on rather than a string each consumer has to parse.
export const EventType = Schema.Literals(["Normal", "Warning"]);
export type EventType = typeof EventType.Type;

// The object an event is about. kind and name stay the API's free-form
// reference values instead of a closed set of kinds: controllers emit
// events for custom resources too, so listing the kinds tracked today
// would reject real events. namespace is null for a cluster-scoped object
// such as a Node or a PersistentVolume, which keeps "no namespace" visible
// rather than borrowing the event's own.
export const EventObject = Schema.Struct({
  kind: Schema.String,
  name: Schema.String,
  namespace: Schema.NullOr(Schema.String),
  uid: Schema.optional(Schema.NullOr(Schema.String)),
});
export type EventObject = typeof EventObject.Type;

// The API counts an aggregated event in whole occurrences and omits the
// field until it aggregates, so an absent count stays absent instead of
// being read as a single occurrence.
const EventCount = Schema.Natural;

// A cluster event as the timeline lists it: what happened (reason and
// message), to which object, how severe and how often. firstSeen and
// lastSeen are the API's own observation times; an unaggregated event
// reports only one, so each stays null separately and the UI can tell
// which one it actually has. reason and reportingComponent are open API
// strings ("Scheduled", "BackOff", "kubelet", ..., plus custom
// controllers), so they are not enumerated.
export const Event = Schema.Struct({
  count: Schema.optional(EventCount),
  // ISO 8601, as the API returns metadata.creationTimestamp.
  created: Schema.String,
  firstSeen: Schema.NullOr(Schema.String),
  involvedObject: EventObject,
  lastSeen: Schema.NullOr(Schema.String),
  message: Schema.String,
  name: Schema.String,
  namespace: Schema.String,
  reason: Schema.String,
  reportingComponent: Schema.NullOr(Schema.String),
  type: EventType,
});
export type Event = typeof Event.Type;
