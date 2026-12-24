import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";

export const UptimeWindow = Schema.Literals([7, 30]);
export type UptimeWindow = typeof UptimeWindow.Type;

const UptimeStatus = Schema.Literals([
  "operational",
  "degraded",
  "outage",
  "unknown",
]);
export type UptimeStatus = typeof UptimeStatus.Type;

const UptimeDay = Schema.Struct({
  date: Schema.String,
  downtimeMinutes: Schema.NullOr(Schema.Finite),
  sampleCount: Schema.Finite,
  status: Schema.Literals(["operational", "degraded", "outage", "no-data"]),
  uptimePercent: Schema.NullOr(Schema.Finite),
});
export type UptimeDay = typeof UptimeDay.Type;

const UptimeService = Schema.Struct({
  currentStatus: Schema.Union([UptimeStatus, Schema.Literal("scaled-to-zero")]),
  days: Schema.Array(UptimeDay),
  downtimeMinutes: Schema.NullOr(Schema.Finite),
  errorBudgetRemainingPercent: Schema.NullOr(Schema.Finite),
  id: Schema.String,
  kind: Schema.Literals(["Deployment", "StatefulSet", "DaemonSet"]),
  name: Schema.String,
  namespace: Schema.String,
  sloTargetPercent: Schema.Finite,
  uptimePercent: Schema.NullOr(Schema.Finite),
});
export type UptimeService = typeof UptimeService.Type;

const UptimeSnapshot = Schema.Struct({
  generatedAt: Schema.String,
  metricsAvailable: Schema.Boolean,
  overallStatus: UptimeStatus,
  overallUptimePercent: Schema.NullOr(Schema.Finite),
  services: Schema.Array(UptimeService),
  sloTargetPercent: Schema.Finite,
  windowDays: UptimeWindow,
});
export type UptimeSnapshot = typeof UptimeSnapshot.Type;

export const UptimeRpcs = RpcGroup.make(
  Rpc.make("GetUptimeStatus", {
    payload: { days: Schema.optional(UptimeWindow) },
    success: UptimeSnapshot,
  })
);
