import { Schema } from "effect";

export const WakePhase = Schema.Literals([
  "requested",
  "sent",
  "fresh-host-heartbeat",
  "node-ready",
  "services-recovered",
  "timed-out",
]);

export const WakeTargetAlias = Schema.String.check(
  Schema.isPattern(/^[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?$/u)
);

export const WakeRequest = Schema.Struct({
  alias: WakeTargetAlias,
  confirmation: WakeTargetAlias,
});
export type WakeRequest = typeof WakeRequest.Type;

export const WakeStatus = Schema.Struct({
  alias: WakeTargetAlias,
  freshHeartbeatAt: Schema.NullOr(Schema.String),
  id: Schema.String,
  nodeReadyAt: Schema.NullOr(Schema.String),
  note: Schema.String,
  phase: WakePhase,
  requestedAt: Schema.String,
  sentAt: Schema.NullOr(Schema.String),
  servicesRecoveredAt: Schema.NullOr(Schema.String),
  timedOutAt: Schema.NullOr(Schema.String),
});
export type WakeStatus = typeof WakeStatus.Type;
