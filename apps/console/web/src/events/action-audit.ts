import type { AuditEntry } from "@homelab/api/actions";

import { actionLabels } from "../action-choices.ts";
import { readQuery } from "../data/reading.ts";
import { localTimestamp } from "../data/time.ts";
import { EventsPageDef } from "./events-page-def.ts";

export const ActionAudit = EventsPageDef.fragment((h) => {
  const audit = readQuery(h.queries.audit);
  if (audit.state === "down") {
    return h.p
      .class("audit-status")
      .attr("role", "status")
      .children("Action audit is unavailable.");
  }
  if (audit.data === null) {
    return null;
  }
  if (audit.data.length === 0) {
    return null;
  }
  return h.section
    .attrs({ "aria-label": "Console action audit" })
    .class("audit-panel")
    .children(
      h.div
        .class("audit-header")
        .children(
          h.h2.children("Console action audit"),
          h.span.class("audit-count").children(String(audit.data.length))
        ),
      h.ol.class("audit-list").children(
        audit.data.map((entry) =>
          h.li
            .key(`${entry.id}/${entry.phase}`)
            .class("audit-item")
            .children(
              h.time
                .attr("datetime", entry.at)
                .children(localTimestamp(entry.at)),
              ` · ${entry.actor} · `,
              details(entry),
              ` · ${entry.phase}`
            )
        )
      )
    );
});

const details = (entry: AuditEntry) => {
  if (entry.action === "FlagEmailFeedback") {
    return `${actionLabels[entry.action]} · ${entry.correctLabel} · model ${entry.modelVersion}`;
  }
  if ("model" in entry) {
    return `${actionLabels[entry.action]} · ${entry.model} · ${entry.version}`;
  }
  if (entry.action === "WakeMachine") {
    return `${actionLabels[entry.action]} · ${entry.target.name}`;
  }
  return [
    `${actionLabels[entry.action]} · ${entry.target.namespace}/${entry.target.name}`,
    entry.replicas === undefined ? "" : ` (${entry.replicas})`,
    entry.storageGi === undefined ? "" : ` (${entry.storageGi} GiB)`,
    entry.revision === undefined ? "" : ` · revision ${entry.revision}`,
  ].join("");
};
