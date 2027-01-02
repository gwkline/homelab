import type { UptimeService } from "@homelab/api/uptime";
import { StatusDot } from "@homelab/design/Status";
import type { Html } from "effect/ui/html";

import { percent, statuses } from "./service-history.ts";
import type { Message } from "./uptime-message.ts";
import { summarizeServices } from "./uptime-summary.ts";

export const StatusSummary = (
  h: Html.H<typeof Message.Type>,
  services: readonly UptimeService[],
  sloTargetPercent: number
) => {
  const {
    failingRouteCount,
    measuredCount,
    meetingCount,
    overallStatus,
    overallUptimePercent,
    unverifiedRouteCount,
  } = summarizeServices(services);
  const status = statuses[overallStatus];
  return h.section
    .attrs({ "aria-label": "Service status" })
    .class("uptime-summary")
    .children(
      StatusDot(h, status.kind, status.label),
      h.span.children(
        h.strong.children(percent(overallUptimePercent)),
        " observed replica uptime"
      ),
      measuredCount === 0
        ? h.span.children(`${sloTargetPercent}% target`)
        : h.span.children(
            h.strong.children(`${meetingCount} of ${measuredCount}`),
            ` meet ${sloTargetPercent}% target`
          ),
      failingRouteCount === 0
        ? null
        : h.span.children(
            h.strong.children(String(failingRouteCount)),
            failingRouteCount === 1
              ? " route check failing"
              : " route checks failing"
          ),
      unverifiedRouteCount === 0
        ? null
        : h.span.children(
            h.strong.children(String(unverifiedRouteCount)),
            unverifiedRouteCount === 1
              ? " route check unverified"
              : " route checks unverified"
          )
    );
};
