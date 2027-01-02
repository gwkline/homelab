import {
  reachabilityChecks,
  reachabilityVerdict,
} from "@homelab/api/reachability";
import type {
  EvidenceState,
  ReachabilityEvidence,
  ReachabilityVerdict,
} from "@homelab/api/reachability";
import type { UptimeService } from "@homelab/api/uptime";
import { StatusDot } from "@homelab/design/Status";
import { DateTime } from "effect";
import type { Html } from "effect/ui/html";

import type { Message } from "./uptime-message.ts";

const verdicts: Record<
  ReachabilityVerdict,
  { kind: "danger" | "neutral" | "ok" | "unknown" | "warn"; label: string }
> = {
  "auth-required": { kind: "warn", label: "Sign-in required" },
  "backend-unready": { kind: "danger", label: "Backend not ready" },
  reachable: { kind: "ok", label: "Reachable" },
  "route-failing": { kind: "danger", label: "Failing" },
  "scaled-to-zero": { kind: "neutral", label: "Not expected" },
  unverified: { kind: "unknown", label: "Unverified" },
};

const reasons: Record<EvidenceState, string> = {
  "auth-required": "asked for sign-in",
  "evidence-unavailable": "check results unavailable",
  "html-fallback": "got a web page instead of the API",
  "not-probed": "never checked",
  ok: "expected response",
  "server-error": "server error",
  stale: "last check is out of date",
  timeout: "timed out",
  "tls-error": "certificate not trusted",
  "unexpected-response": "unexpected response",
  unreachable: "could not connect",
  "vantage-unavailable": "checking machine was offline",
};

export const observedAt = (iso: string) =>
  `${DateTime.format(DateTime.makeUnsafe(iso), {
    day: "numeric",
    hour: "2-digit",
    hourCycle: "h23",
    minute: "2-digit",
    month: "short",
    timeZone: "UTC",
  })} UTC`;

const labelOf = ({ checkId }: ReachabilityEvidence) =>
  reachabilityChecks.find(({ id }) => id === checkId)?.label ?? checkId;

export const RouteStatuses = (
  h: Html.H<typeof Message.Type>,
  { checks, currentStatus }: UptimeService
) =>
  checks.map((evidence) => {
    const verdict =
      verdicts[reachabilityVerdict(currentStatus, evidence.state)];
    return h.div
      .key(evidence.checkId)
      .class("uptime-route")
      .children(
        StatusDot(h, verdict.kind, `${labelOf(evidence)}: ${verdict.label}`)
      );
  });

export const RouteDetails = (
  h: Html.H<typeof Message.Type>,
  { checks }: UptimeService
) =>
  checks.length === 0
    ? h.p.class("muted").children("No end-to-end check for this service.")
    : h.ul
        .attrs({ "aria-label": "Route checks", role: "list" })
        .class("uptime-checks")
        .children(
          checks.map((evidence) =>
            h.li
              .key(evidence.checkId)
              .children(
                [
                  `${labelOf(evidence)}: ${reasons[evidence.state]}`,
                  evidence.state === "stale" && evidence.lastOutcome !== null
                    ? `was: ${reasons[evidence.lastOutcome]}`
                    : null,
                  evidence.observedAt === null
                    ? null
                    : observedAt(evidence.observedAt),
                  evidence.latencyMs === null
                    ? null
                    : `${evidence.latencyMs} ms`,
                ]
                  .filter((part) => part !== null)
                  .join(" · ")
              )
          )
        );
