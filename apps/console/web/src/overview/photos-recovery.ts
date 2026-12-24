import { Icon } from "@homelab/design/Icon";
import { Schema } from "effect";
import type { Html } from "effect/ui/html";

import type { Finding } from "./overview-health.ts";

const Copy = Schema.Struct({
  backupFailed: Schema.Boolean,
  drillFailed: Schema.Boolean,
  outcomes: Schema.Array(Schema.Boolean),
  overdue: Schema.Boolean,
  point: Schema.NullOr(Schema.Int),
  retest: Schema.Boolean,
  tested: Schema.NullOr(Schema.Int),
});

export const Recovery = Schema.Union([
  Schema.Struct({ state: Schema.Literals(["unknown", "stale"]) }),
  Schema.Struct({
    local: Copy,
    offsite: Copy,
    state: Schema.Literal("reported"),
  }),
]);

const date = (seconds: number) =>
  new Date(seconds * 1000).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

const backupAction = (copy: typeof Copy.Type) => {
  if (copy.backupFailed) {
    return "Backup failed. Retry the copy.";
  }
  if (copy.overdue) {
    return "Backup overdue. Run a new copy.";
  }
  return copy.point === null ? "No backup recorded" : null;
};

const drillAction = (copy: typeof Copy.Type) => {
  if (copy.drillFailed) {
    return "Restore failed. Investigate before importing.";
  }
  if (copy.retest) {
    return "Repeat the restore test.";
  }
  return copy.tested === null ? "Restore untested" : null;
};

const copyRow = <M>(h: Html.H<M>, name: string, copy: typeof Copy.Type) => {
  const backup = backupAction(copy);
  const drill = drillAction(copy);
  const outcomes = copy.outcomes.map((pass) => (pass ? "Passed" : "Failed"));
  return h.div.class("recovery-copy").children(
    h.div.children(
      h.h3.children(name),
      outcomes.length
        ? h.div
            .class("recovery-attempts")
            .attrs({
              "aria-label": `Backup attempts, oldest first. ${outcomes.join(", ")}`,
              role: "img",
            })
            .children(
              ...outcomes.map((label, index) =>
                h.span
                  .key(String(index))
                  .attr("data-outcome", label)
                  .children(
                    Icon(h, {
                      name: label === "Passed" ? "check" : "x",
                      size: "0.875rem",
                    })
                  )
              )
            )
        : null
    ),
    h.div.children(
      backup ? h.strong.children(backup) : null,
      copy.point ? h.p.children(`Backup from ${date(copy.point)}`) : null
    ),
    h.div.children(
      drill ? h.strong.children(drill) : null,
      copy.tested ? h.p.children(`Restore passed ${date(copy.tested)}`) : null
    )
  );
};

export const recoveryFindings = (
  reading: typeof Recovery.Type | undefined
): Finding[] => {
  if (reading?.state !== "reported") {
    return [];
  }
  return (
    [
      ["Local backup", reading.local],
      ["Offsite backup", reading.offsite],
    ] as const
  ).flatMap(([name, copy]) => {
    const detail = [
      copy.backupFailed || copy.overdue ? backupAction(copy) : null,
      copy.drillFailed ? drillAction(copy) : null,
    ]
      .filter(Boolean)
      .join(" ");
    return detail
      ? [
          {
            action: "See backup history",
            detail,
            href: "#recovery-heading",
            kind: "Photos",
            name,
            unknown: false,
          },
        ]
      : [];
  });
};

export const recoveryPanel = <M>(
  h: Html.H<M>,
  reading: typeof Recovery.Type | undefined
) => {
  if (!reading) {
    return null;
  }
  const title = h.h2.attr("id", "recovery-heading").children("Photos recovery");
  const panel = h.section
    .class("overview-panel", "photos-storage")
    .attrs({ "aria-labelledby": "recovery-heading" });
  if (reading.state !== "reported") {
    return panel.children(
      title,
      h.p.children(
        reading.state === "stale"
          ? "Updates stopped. Check the recovery host for the latest results."
          : "Backup and restore results are unknown. Check the recovery report."
      )
    );
  }
  return panel.children(
    title,
    h.p.children("Operator reports · Recent backup attempts, oldest first"),
    copyRow(h, "Local", reading.local),
    copyRow(h, "Offsite", reading.offsite)
  );
};
