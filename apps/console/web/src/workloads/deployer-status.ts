import { readQuery } from "../data/reading.ts";
import { localTimestamp } from "../data/time.ts";
import type { Group } from "./workloads-model.ts";
import { WorkloadsPageDef } from "./workloads-page-def.ts";

export const DeployerSchedule = WorkloadsPageDef.fragment((h) => {
  const reading = readQuery(h.queries.deployer);
  const schedule = reading.data?.schedule;
  const empty =
    reading.state === "connecting"
      ? "Loading deployer status…"
      : "Deployer status unavailable.";
  const label = schedule
    ? `${schedule.paused ? "Paused" : "Scheduled"} · ${schedule.active ? "Sync in progress" : "No sync in progress"}${reading.state === "down" ? " · Last known status" : ""}`
    : undefined;
  return h.section.children(
    h.p.attr("role", "status").children(label ? `Deployer: ${label}` : empty),
    reading.data?.queuePending
      ? h.p.children("A rollback is pending. Resume after it finishes.")
      : null,
    h.children.actions()
  );
});

export const AppDeployerStatus = WorkloadsPageDef.fragment(
  (h, group: Group) => {
    if (
      !group.uid ||
      (group.kind !== "Deployment" && group.kind !== "StatefulSet")
    ) {
      return null;
    }
    const reading = readQuery(h.queries.deployer);
    const { app, rollback, schedule } = reading.data ?? {};
    if (!app || app.uid !== group.uid) {
      if (reading.state === "down") {
        return h.p.children("Deployer status unavailable.");
      }
      return h.p.children(
        reading.state === "connecting"
          ? "Loading deployer status…"
          : "No deployer revision recorded."
      );
    }
    return h.section.children(
      h.h2.children("Deployer"),
      reading.state === "down"
        ? h.p.children("Showing last known deployer status.")
        : null,
      h.dl.children(
        h.div.children(
          h.dt.children("Last changed in"),
          h.dd.children(h.code.children(app.revision))
        ),
        h.div.children(
          h.dt.children("Last rollout confirmed"),
          h.dd.children(
            app.syncedAt === null
              ? "Not recorded"
              : h.time
                  .attr("datetime", app.syncedAt)
                  .children(localTimestamp(app.syncedAt))
          )
        ),
        h.div.children(
          h.dt.children("Previous good revision"),
          h.dd.children(
            app.previous
              ? h.code.children(app.previous.revision)
              : "Not available"
          )
        )
      ),
      rollback
        ? h.p
            .attr("role", "status")
            .children(
              `Rollback ${rollback.state} · `,
              h.code.children(rollback.revision),
              ` · ${rollback.message}`
            )
        : null,
      app.previous && schedule && (!schedule.paused || schedule.active)
        ? h.p.children(
            "Pause the deployer and wait for any active sync to finish before rolling back."
          )
        : null
    );
  }
);
