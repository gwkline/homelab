import { isBackupStorage } from "@homelab/api/action-policy";
import type {
  StorageObservation,
  StorageSnapshot,
  StorageTrends,
  StorageVolume,
} from "@homelab/api/storage";
import { TimeSeriesChart } from "@homelab/design/TimeSeriesChart";
import { AsyncResult } from "effect/reactivity";

import { readQuery } from "../data/reading.ts";
import { AppRoute } from "../registry/routes.ts";
import {
  formatBytes,
  historySummary,
  snapshotTime,
  utilizationLabel,
  valueOf,
} from "./storage-format.ts";
import {
  StorageMessage,
  StoragePageDef,
  fastestChangeOf,
  observationOf,
} from "./storage-page-def.ts";
import { focusVolume, returnToVolume } from "./volume-focus.ts";

const Page = StoragePageDef;
const day = 86_400_000;
const timeToFull = (bytesPerDay: number, days: number | null) => {
  if (bytesPerDay <= 0) {
    return "Usage is not growing";
  }
  if (days === null || !Number.isFinite(days)) {
    return "Free space not available";
  }
  if (days <= 0) {
    return "No free space reported";
  }
  return days < 1 ? "Less than a day" : `About ${Math.ceil(days)} days`;
};

export const capacityTrendOf = (
  volume: StorageVolume | undefined,
  trends: StorageTrends | null,
  node?: string
) => {
  if (!volume || !trends) {
    return null;
  }
  const change = fastestChangeOf(volume, trends.series, node)?.change;
  if (!change) {
    return null;
  }
  const bytesPerDay = (change.bytes * day) / (change.lastAt - change.firstAt);
  const sample =
    volume.observations.find((value) => value.node === change.node) ??
    (change.node === null && volume.observations.length === 1
      ? volume.observations[0]
      : undefined);
  const free = sample?.available;
  const daysToFull =
    free?._tag === "observed" && bytesPerDay > 0
      ? free.value / bytesPerDay
      : null;
  return Number.isFinite(bytesPerDay)
    ? { bytesPerDay, daysToFull, node: change.node }
    : null;
};

const VolumeCapacity = Page.fragment(
  (
    h,
    volume: StorageVolume | undefined,
    trends: StorageTrends | null,
    claim: string,
    namespace: string,
    node: string | undefined
  ) => {
    const selectedBackup = isBackupStorage({ name: claim, namespace });
    const pvc = readQuery(h.queries.pvc);
    const trend = capacityTrendOf(volume, trends, node);
    return h.div.children(
      h.h3.children("Capacity trend"),
      trend
        ? h.dl
            .class("storage-evidence")
            .children(
              h.div.children(
                h.dt.children("Growth rate"),
                h.dd.children(
                  `${formatBytes(trend.bytesPerDay)}/day`,
                  trend.node ? ` · ${trend.node}` : ""
                )
              ),
              h.div.children(
                h.dt.children("Estimated time to full"),
                h.dd.children(timeToFull(trend.bytesPerDay, trend.daysToFull))
              )
            )
        : h.p.children("Not enough current data to estimate growth."),
      trend?.daysToFull !== null && trend?.daysToFull !== undefined
        ? h.p.children(
            "Estimate assumes the same growth rate and uses reported filesystem free space, which may be shared."
          )
        : null,
      selectedBackup && pvc.data
        ? h.p.children(
            `Requested size: ${pvc.data.requestedStorage}.`,
            pvc.state === "live" && !pvc.data.canExpand
              ? " Expansion isn’t available for this volume."
              : ""
          )
        : null,
      selectedBackup && pvc.state === "down"
        ? h.p
            .attr("role", "status")
            .children("Volume action status unavailable.")
        : null,
      selectedBackup ? h.children.pvcActions() : null
    );
  }
);

const VolumeSource = Page.fragment(
  (
    h,
    machine: string | null | undefined,
    sample: StorageObservation | undefined
  ) =>
    h.p.children(
      machine
        ? h.a
            .attrs({
              href: AppRoute.Machine.href({ params: { name: machine } }),
            })
            .children(machine)
        : "Highest reported usage across machines",
      sample ? ` · ${snapshotTime(sample.lastObservedAt)}` : null
    )
);

export const VolumeHistory = Page.fragment(
  (
    h,
    snapshot: StorageSnapshot | null,
    trends: StorageTrends | null,
    claim: string | undefined,
    namespace: string | undefined,
    node: string | undefined,
    range: "1h" | "6h" | "24h" | "7d",
    hoverAt: number | null,
    onHover: (
      at: number | null
    ) => ReturnType<typeof StorageMessage.HoveredHistory>
  ) => {
    if (!claim || !namespace) {
      return null;
    }
    const volume = snapshot?.volumes.find(
      (entry) => entry.claim === claim && entry.namespace === namespace
    );
    const sample =
      volume && (node || volume.observations.length === 1)
        ? observationOf(volume, node)
        : undefined;
    const close = () => {
      const route = h.props.route;
      returnToVolume(
        namespace,
        claim,
        node,
        route._tag === "Storage" && route.search.returnTo === "volume-row"
      );
      return StorageMessage.ClearSelection();
    };
    const selected = AsyncResult.match(h.queries.history, {
      onFailure: () =>
        h.p.attrs({ role: "alert" }).children("Volume history query failed."),
      onInitial: () =>
        h.p
          .attrs({ role: "status" })
          .children(`Loading ${range} filesystem history…`),
      onSuccess: ({ value }) => {
        if (value.state !== "ok") {
          const messages = {
            denied: "Metrics access denied.",
            failed: "History could not be read. Retrying automatically.",
            "no-samples": "No historical samples for this scope.",
            unavailable: "History unavailable. Retrying automatically.",
          } as const;
          return h.p
            .attrs({
              role:
                value.state === "denied" || value.state === "failed"
                  ? "alert"
                  : "status",
            })
            .children(messages[value.state]);
        }
        const subject =
          node === undefined
            ? `${namespace}/${claim} · highest machine reading`
            : `${namespace}/${claim} · machine ${node}`;
        const summary = historySummary(value.points);
        return h.div.class("volume-trend").children(
          summary
            ? h.div
                .class("volume-change")
                .children(
                  h.strong.children(summary.label),
                  h.span.children(summary.readings),
                  h.span.children(summary.window)
                )
            : h.p.children(
                "Two readings at different times are needed to show a change."
              ),
          TimeSeriesChart(h, {
            format: formatBytes,
            hoverAt,
            onDismiss: close,
            onHover: (at) => onHover(at),
            series: [{ label: subject, points: value.points }],
            subject: `Volume usage in bytes over ${range}`,
          })
        );
      },
    });
    const machine = node ?? sample?.node;
    return h.section
      .key(`${namespace}/${claim}`)
      .on("keydown", (event) =>
        event.key === "Escape" && hoverAt === null ? close() : undefined
      )
      .class("storage-detail")
      .attrs({ "aria-labelledby": "storage-detail-title" })
      .children(
        h.div
          .class("storage-detail-heading")
          .children(
            h.div.children(
              h.span.class("storage-eyebrow").children(`App volume · ${range}`),
              h.h2
                .attrs({ id: "storage-detail-title", tabindex: "-1" })
                .onMount(focusVolume({}))
                .children(`${namespace}/${claim}`),
              volume
                ? VolumeSource(h, machine, sample)
                : h.p.children(
                    "No current filesystem readings for this volume."
                  )
            ),
            h.button
              .class("button", "button-secondary", "button-sm")
              .attrs({ type: "button" })
              .on("click", close)
              .children("Close detail")
          ),
        sample
          ? h.dl.class("volume-facts").children(
              ...[
                { label: "Used", value: valueOf(sample.used, "used") },
                {
                  label: "Free",
                  value: valueOf(sample.available, "free space"),
                },
                {
                  label: "Capacity",
                  value: valueOf(sample.capacity, "capacity"),
                },
                { label: "Full", value: utilizationLabel(sample) },
              ].map(({ label, value }) =>
                h.div
                  .key(label)
                  .children(h.dt.children(label), h.dd.children(value))
              )
            )
          : null,
        selected,
        VolumeCapacity(h, volume, trends, claim, namespace, node),
        h.details.children(
          h.summary.children("How to read this history"),
          h.p.children(
            "Each point uses the recorded sample time. Replacing a volume under the same name can combine its history with the previous volume."
          )
        )
      );
  }
);
