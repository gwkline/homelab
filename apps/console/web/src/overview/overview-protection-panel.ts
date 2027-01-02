import type { OverviewDataset } from "@homelab/api/overview-evidence";
import { StatusBadge } from "@homelab/design/Status";
import type { Html } from "effect/ui/html";

import {
  checkedAt,
  evidenceNotice,
  panel,
  storageLink,
} from "./overview-evidence-primitives.ts";
import type { OverviewIncidents } from "./overview-incidents.ts";

type ProtectionState =
  | OverviewDataset["backup"]["state"]
  | OverviewDataset["restore"]["state"];
const protectionStatus: Record<ProtectionState, string> = {
  disabled: "Disabled",
  failed: "Failed",
  never: "Never recorded",
  ok: "Recent",
  overdue: "Overdue",
  "suspended-template": "Suspended template",
  unavailable: "Evidence unavailable",
  verified: "Verified",
};

const protectionTone = {
  failed: "danger",
  overdue: "warn",
} as const;

const protectionReading = <M>(
  h: Html.H<M>,
  state: ProtectionState,
  time: string | null,
  note: string | null,
  current: boolean
) =>
  h.dd.children(
    StatusBadge(
      h,
      state === "failed" || state === "overdue"
        ? protectionTone[state]
        : "neutral",
      !current && (state === "ok" || state === "verified")
        ? `Last reported: ${protectionStatus[state]}`
        : protectionStatus[state]
    ),
    time ? checkedAt(h, time) : null,
    note ? h.span.class("evidence-muted").children(note) : null
  );

export const protectionPanel = <M>(h: Html.H<M>, view: OverviewIncidents) => {
  const current = view.freshness.some(
    ({ id, state }) => id === "backups" && state === "live"
  );
  return panel(h, "overview-protection").children(
    h.div
      .class("overview-panel-heading")
      .children(
        h.h2
          .attr("id", "overview-protection")
          .children("Backups & restore drills"),
        storageLink(h)
      ),
    evidenceNotice(h, view, "backups"),
    view.datasets.length
      ? h.ul.class("evidence-list").children(
          ...view.datasets.map(
            ({ backup, cadenceHours, id, label, restore, scope }) =>
              h.li
                .key(id)
                .class("evidence-dataset")
                .children(
                  h.div.children(
                    h.h3.children(label),
                    h.p
                      .class("evidence-muted")
                      .children(
                        scope,
                        cadenceHours === null
                          ? null
                          : ` · Every ${cadenceHours} hours`
                      )
                  ),
                  h.dl
                    .class("evidence-protection-fields")
                    .children(
                      h.div.children(
                        h.dt.children("Last completed backup"),
                        protectionReading(
                          h,
                          backup.state,
                          backup.lastCompletedAt,
                          backup.note,
                          current
                        )
                      ),
                      h.div.children(
                        h.dt.children("Last verified restore"),
                        protectionReading(
                          h,
                          restore.state,
                          restore.lastVerifiedAt,
                          restore.note,
                          current
                        )
                      )
                    )
                )
          )
        )
      : h.p.class("evidence-muted").children("No dataset evidence received.")
  );
};
