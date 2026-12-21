import type { StorageObservation, StorageSnapshot } from "@homelab/api/storage";
import { TimeSeriesChart } from "@homelab/design/TimeSeriesChart";
import { AsyncResult } from "effect/reactivity";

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
  observationOf,
} from "./storage-page-def.ts";
import { focusVolume, returnToVolume } from "./volume-focus.ts";

const Page = StoragePageDef;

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
      returnToVolume(namespace, claim);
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
              VolumeSource(h, machine, sample)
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
        h.details.children(
          h.summary.children("How to read this history"),
          h.p.children(
            "Each point uses the recorded sample time. Replacing a volume under the same name can combine its history with the previous volume."
          )
        )
      );
  }
);
