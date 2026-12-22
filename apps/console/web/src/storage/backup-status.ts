import { backupStorage } from "@homelab/api/action-policy";
import type { BackupStatus } from "@homelab/api/actions";
import { Status } from "@homelab/design/Status";

import { readQuery } from "../data/reading.ts";
import { localTimestamp } from "../data/time.ts";
import { StoragePageDef } from "./storage-page-def.ts";
import { volumeLink } from "./volume-link.ts";

const freshnessText = {
  fresh: "Backup is recent",
  overdue: "Backup is overdue",
  unknown: "No successful backup recorded",
} as const;

const activeWork = (backup: BackupStatus | null) => {
  if (backup?.activeBackup) {
    return "Backup in progress.";
  }
  if (backup?.activeDrill) {
    return "Restore drill in progress.";
  }
  return backup?.activeCleanup ? "Backup cleanup in progress." : null;
};

export const BackupStatusPanel = StoragePageDef.fragment((h) => {
  const { data, state } = readQuery(h.queries.backup);
  const active = activeWork(data);
  const unavailable = data
    ? "Backup status unavailable. Showing the last known status."
    : "Backup status unavailable.";
  return h.section
    .class("storage-pressure")
    .attrs({ "aria-labelledby": "backup-status-title" })
    .children(
      h.h2.attr("id", "backup-status-title").children("Backup & restore drill"),
      state === "down" || !data
        ? h.p
            .attr("role", "status")
            .children(
              state === "connecting" ? "Loading backup status…" : unavailable
            )
        : null,
      data
        ? h.dl
            .class("storage-evidence")
            .children(
              h.div.children(
                h.dt.children("Knowledge database backup"),
                h.dd.children(
                  Status(
                    h,
                    data.freshness === "overdue" ? "warn" : "neutral",
                    freshnessText[data.freshness]
                  )
                ),
                data.lastSuccess
                  ? h.dd.children(
                      "Last success: ",
                      h.time
                        .attr("datetime", data.lastSuccess)
                        .children(localTimestamp(data.lastSuccess))
                    )
                  : null
              ),
              h.div.children(
                h.dt.children("Last restore drill"),
                h.dd.children(
                  data.lastDrill
                    ? [
                        data.lastDrill.outcome === "succeeded"
                          ? "Passed · "
                          : "Failed · ",
                        h.time
                          .attr("datetime", data.lastDrill.at)
                          .children(localTimestamp(data.lastDrill.at)),
                      ]
                    : "No completed drill recorded"
                )
              )
            )
        : null,
      active ? h.p.attr("role", "status").children(active) : null,
      h.children.backupActions(),
      h.p.children(
        h.a
          .attr(
            "href",
            volumeLink(
              h.props.route,
              { claim: backupStorage.name, namespace: backupStorage.namespace },
              undefined
            )
          )
          .children("View backup volume")
      ),
      data
        ? h.details.children(
            h.summary.children("Backup details"),
            h.p.children(
              "Schedule: ",
              h.code.children(data.schedule),
              ". The drill reads a dump without restoring a database."
            )
          )
        : null
    );
});
