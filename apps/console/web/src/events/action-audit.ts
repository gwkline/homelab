import type { AuditEntry } from "@homelab/api/actions";

import { actionLabels } from "../action-choices.ts";
import { readQuery } from "../data/reading.ts";
import { localTimestamp } from "../data/time.ts";
import { EventsPageDef } from "./events-page-def.ts";

export const ActionAudit = EventsPageDef.fragment((h) => {
  const audit = readQuery(h.queries.audit);
  return h.section
    .class("events-list")
    .children(
      h.h2.children("Console action audit"),
      audit.state === "down"
        ? h.p.attr("role", "status").children("Action audit is unavailable.")
        : null,
      audit.data === null && audit.state !== "down"
        ? h.p.attr("role", "status").children("Loading action audit…")
        : null,
      audit.data?.length === 0
        ? h.p.children("No Console actions recorded.")
        : null,
      audit.data?.length
        ? h.ol.children(
            audit.data.map((entry) =>
              h.li
                .key(`${entry.id}/${entry.phase}`)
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
        : null
    );
});

const details = (entry: AuditEntry) => {
  if (entry.action === "FlagEmailFeedback") {
    return `${actionLabels[entry.action]} · ${entry.correctLabel} · model ${entry.modelVersion}`;
  }
  if ("model" in entry) {
    return `${actionLabels[entry.action]} · ${entry.model} · ${entry.version}`;
  }
  return [
    `${actionLabels[entry.action]} · ${entry.target.namespace}/${entry.target.name}`,
    entry.replicas === undefined ? "" : ` (${entry.replicas})`,
    entry.storageGi === undefined ? "" : ` (${entry.storageGi} GiB)`,
    entry.revision === undefined ? "" : ` · revision ${entry.revision}`,
  ].join("");
};
