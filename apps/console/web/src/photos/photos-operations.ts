import type { PhotosOperations } from "@homelab/api/photos";
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";

import { PhotosPage } from "./photos-component.ts";

const date = (seconds: number) =>
  new Date(seconds * 1000).toLocaleString(undefined, {
    dateStyle: "short",
    timeStyle: "short",
  });

type Observation = PhotosOperations[keyof PhotosOperations];
const availability = (reading: Exclude<Observation, { state: "reported" }>) =>
  reading.state === "unknown"
    ? "Unknown"
    : `Stale · ${date(reading.observedAt)}`;

const backlog = (reading: PhotosOperations["previewBacklog"], now: number) => {
  if (reading.state === "stale") {
    const minutes = Math.floor((now - reading.observedAt) / 60);
    return minutes >= 15 ? `Stale · ${minutes} min old` : availability(reading);
  }
  if (reading.state === "unknown") {
    return availability(reading);
  }
  const { active, failed, waiting } = reading;
  return active || failed || waiting
    ? [
        waiting && `${waiting} waiting`,
        active && `${active} active`,
        failed && `${failed} failed`,
      ]
        .filter(Boolean)
        .join(" · ")
    : "0 pending";
};

const progress = (reading: PhotosOperations["importProgress"]) =>
  reading.state === "reported"
    ? `${reading.completed} / ${reading.total} · ${reading.status}${reading.failed ? ` · ${reading.failed} failed` : ""}`
    : availability(reading);

type Copy = Extract<
  PhotosOperations["recovery"],
  { state: "reported" }
>["local"];
const drill = ({ drillFailed, retest, tested }: Copy) => {
  const last =
    tested === null
      ? "Not verified"
      : `${drillFailed ? "Last verified" : "Verified"} ${date(tested)}`;
  return [drillFailed && "Failed", last, retest && "Retest due"]
    .filter(Boolean)
    .join(" · ");
};

const RecoveryCopy = PhotosPage.fragment(
  (h, { copy, label }: { copy: Copy; label: string }) =>
    h.div.children(
      h.h4.children(label),
      h.p.children(
        copy.point === null
          ? "No backup recorded"
          : `Backup point: ${date(copy.point)}`,
        copy.backupFailed ? " · Latest backup failed" : null,
        copy.overdue ? " · Overdue" : null
      ),
      h.p.children("Restore drill: ", drill(copy))
    )
);

const unknownOperations = {
  importProgress: { state: "unknown" },
  previewBacklog: { state: "unknown" },
  recovery: { state: "unknown" },
} as const;

const panelReading = (
  h: Parameters<Parameters<typeof PhotosPage.fragment>[0]>[0]
) => {
  const status = AsyncResult.value(h.queries.status);
  const result = h.queries.operations;
  if (Option.exists(status, ({ state }) => state === "denied")) {
    return null;
  }
  if (AsyncResult.isSuccess(result)) {
    return result.value;
  }
  if (
    AsyncResult.isFailure(result) &&
    !Option.exists(
      AsyncResult.error(result),
      ({ state }) => state === "denied"
    ) &&
    Option.exists(status, ({ state }) => state === "ready")
  ) {
    return { now: 0, reading: unknownOperations };
  }
  return null;
};

export const OperationsPanel = PhotosPage.fragment((h) => {
  const snapshot = panelReading(h);
  if (!snapshot) {
    return null;
  }
  const {
    now,
    reading: { importProgress, previewBacklog, recovery },
  } = snapshot;
  return h.section
    .class("photos-operations")
    .attrs({ "aria-labelledby": "photos-operations" })
    .children(
      h.h2.attrs({ id: "photos-operations" }).children("Operations"),
      h.div.class("photos-operation-fields").children(
        h.div.children(
          h.h3.children("Preview backlog"),
          h.p.children(backlog(previewBacklog, now))
        ),
        h.div.children(
          h.h3.children("Import progress"),
          h.p.children(progress(importProgress))
        ),
        h.div.children(
          h.h3.children("Backup & restore"),
          recovery.state === "reported"
            ? h.div.class("photos-recovery-copies").children(
                RecoveryCopy(h, { copy: recovery.local, label: "Local" }),
                RecoveryCopy(h, {
                  copy: recovery.offsite,
                  label: "Offsite",
                }),
                h.p.children(
                  "A restore drill checks the database and a bounded media sample."
                )
              )
            : h.p.children(availability(recovery))
        )
      )
    );
});
