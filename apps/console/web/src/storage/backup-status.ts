import { backupStorage } from "@homelab/api/action-policy";
import type { BackupStatus } from "@homelab/api/actions";
import { StatusBadge } from "@homelab/design/Status";

import { readQuery } from "../data/reading.ts";
import { localTimestamp } from "../data/time.ts";
import { AppRoute } from "../registry/routes.ts";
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

const drillTone = (live: boolean, succeeded: boolean) => {
  if (!live) {
    return "neutral";
  }
  return succeeded ? "ok" : "danger";
};

export const BackupStatusPanel = StoragePageDef.fragment((h) => {
  const { data, state } = readQuery(h.queries.backup);
  const live = state === "live";
  const active = live ? activeWork(data) : null;
  const unavailable = data
    ? "Backup status unavailable. Showing the last known status."
    : "Backup status unavailable.";
  return h.section
    .class("storage-backup")
    .attrs({ "aria-labelledby": "backup-status-title" })
    .children(
      h.div
        .class("storage-backup-heading")
        .children(
          h.h2
            .attr("id", "backup-status-title")
            .children("Postgres (Knowledge DB): backup & restore drill"),
          live && data
            ? StatusBadge(
                h,
                data.freshness === "overdue" ? "warn" : "neutral",
                freshnessText[data.freshness]
              )
            : null
        ),
      state === "down" || !data
        ? h.p
            .class("storage-backup-notice")
            .attr("role", "status")
            .children(
              state === "connecting" ? "Loading backup status…" : unavailable
            )
        : null,
      data
        ? h.dl
            .class("storage-backup-evidence")
            .children(
              h.div.children(
                h.dt.children("Last successful backup"),
                h.dd.children(
                  data.lastSuccess
                    ? h.time
                        .attr("datetime", data.lastSuccess)
                        .children(localTimestamp(data.lastSuccess))
                    : "Not recorded"
                )
              ),
              h.div.children(
                h.dt.children("Last restore drill"),
                h.dd.children(
                  data.lastDrill
                    ? [
                        StatusBadge(
                          h,
                          drillTone(
                            live,
                            data.lastDrill.outcome === "succeeded"
                          ),
                          data.lastDrill.outcome === "succeeded"
                            ? "Passed"
                            : "Failed"
                        ),
                        " · ",
                        h.time
                          .attr("datetime", data.lastDrill.at)
                          .children(localTimestamp(data.lastDrill.at)),
                      ]
                    : "No completed drill recorded"
                )
              )
            )
        : null,
      active
        ? h.p
            .class("storage-backup-notice")
            .attr("role", "status")
            .children(active)
        : null,
      h.div.class("storage-backup-controls").children(
        h.children.backupActions(),
        h.a
          .attr(
            "href",
            volumeLink(h.props.route, {
              claim: backupStorage.name,
              namespace: backupStorage.namespace,
            })
          )
          .children("View backup volume")
      ),
      h.p.children(
        h.a
          .attr("href", `${AppRoute.Overview.href()}#overview-protection`)
          .children(
            "View read-only backup and restore evidence for all datasets"
          )
      ),
      data
        ? h.details
            .class("storage-backup-details")
            .children(
              h.summary.children("Backup details"),
              h.p.children(
                "Knowledge database backup schedule: ",
                h.code.children(data.schedule),
                ". The drill reads a dump without restoring a database."
              )
            )
        : null
    );
});
