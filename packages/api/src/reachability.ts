import { Schema } from "effect";

import { serviceId, services } from "./service-identity.ts";
import type { ServiceIdentity } from "./service-identity.ts";

export const ReachabilityCheckId = Schema.Literals([
  "console-ready",
  "executor-health",
  "t3code-environment",
  "t3code-desktop-environment",
  "work-t3code-environment",
  "work-t3code-desktop-environment",
  "chat-discovery",
  "chat-inference",
]);
export type ReachabilityCheckId = typeof ReachabilityCheckId.Type;

export interface ReachabilityCheck {
  readonly id: ReachabilityCheckId;
  readonly label: string;
  readonly path: string;
  readonly service: ServiceIdentity;
}

const check = (
  id: ReachabilityCheckId,
  service: ServiceIdentity,
  path: string,
  label = "Route"
): ReachabilityCheck => ({ id, label, path, service });

const environment = "/.well-known/t3/environment";

// The only requests a probe may make. A vantage supplies each check's
// origin; the path and the expected answer are fixed here and in the
// collector.
export const reachabilityChecks: readonly ReachabilityCheck[] = [
  check("console-ready", services.console, "/readyz"),
  check("executor-health", services.executor, "/health"),
  check("t3code-environment", services.t3code, environment),
  check("t3code-desktop-environment", services.t3codeDesktop, environment),
  check("work-t3code-environment", services.workT3code, environment),
  check(
    "work-t3code-desktop-environment",
    services.workT3codeDesktop,
    environment
  ),
  // Console answers both: Chat has no route of its own.
  check(
    "chat-discovery",
    services.chatModel,
    "/healthz/models/discovery",
    "Model discovery"
  ),
  check("chat-inference", services.chatModel, "/healthz/models", "Inference"),
];

export const checksFor = (service: ServiceIdentity) =>
  reachabilityChecks.filter(
    (entry) => serviceId(entry.service) === serviceId(service)
  );

export const ProbeOutcome = Schema.Literals([
  "ok",
  "auth-required",
  "html-fallback",
  "unexpected-response",
  "server-error",
  "timeout",
  "unreachable",
  "tls-error",
  "vantage-unavailable",
]);
export type ProbeOutcome = typeof ProbeOutcome.Type;

export const ProbeResult = Schema.Struct({
  checkId: ReachabilityCheckId,
  latencyMs: Schema.NullOr(
    Schema.Finite.check(Schema.isBetween({ maximum: 60_000, minimum: 0 }))
  ),
  outcome: ProbeOutcome,
});
export type ProbeResult = typeof ProbeResult.Type;

export const ProbeReport = Schema.Struct({
  results: Schema.Array(ProbeResult).check(
    Schema.isMaxLength(reachabilityChecks.length)
  ),
});
export type ProbeReport = typeof ProbeReport.Type;

export const probeReportPath = "/api/reachability";

export const staleAfterSeconds = 600;

export const EvidenceState = Schema.Union([
  ProbeOutcome,
  Schema.Literals(["stale", "not-probed", "evidence-unavailable"]),
]);
export type EvidenceState = typeof EvidenceState.Type;

export const ReachabilityEvidence = Schema.Struct({
  checkId: ReachabilityCheckId,
  lastOutcome: Schema.NullOr(ProbeOutcome),
  latencyMs: Schema.NullOr(Schema.Finite),
  observedAt: Schema.NullOr(Schema.String),
  serviceId: Schema.String,
  state: EvidenceState,
});
export type ReachabilityEvidence = typeof ReachabilityEvidence.Type;

export type WorkloadStatus =
  | "operational"
  | "degraded"
  | "outage"
  | "unknown"
  | "scaled-to-zero";

export type ReachabilityVerdict =
  | "reachable"
  | "route-failing"
  | "backend-unready"
  | "auth-required"
  | "scaled-to-zero"
  | "unverified";

// Reads a route's evidence against its workload's readiness, which stays a
// separate measurement.
export const reachabilityVerdict = (
  workload: WorkloadStatus,
  state: EvidenceState
): ReachabilityVerdict => {
  if (workload === "scaled-to-zero") {
    return "scaled-to-zero";
  }
  switch (state) {
    case "ok": {
      return "reachable";
    }
    case "auth-required": {
      return "auth-required";
    }
    case "stale":
    case "not-probed":
    case "evidence-unavailable":
    case "vantage-unavailable": {
      return "unverified";
    }
    default: {
      return workload === "outage" ? "backend-unready" : "route-failing";
    }
  }
};
