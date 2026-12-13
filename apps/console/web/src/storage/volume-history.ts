import type { StorageSnapshot } from "@homelab/api/storage";
import { Sparkline } from "@homelab/design/Sparkline";
import { AsyncResult } from "effect/reactivity";

import { formatBytes } from "./storage-format.ts";
import { StorageMessage, StoragePageDef } from "./storage-page-def.ts";

export const VolumeHistory = StoragePageDef.fragment(
  (
    h,
    snapshot: StorageSnapshot | null,
    claim: string | undefined,
    namespace: string | undefined,
    hoverAt: number | null,
    onHover: (
      at: number | null
    ) => ReturnType<typeof StorageMessage.HoveredHistory>
  ) => {
    if (
      claim === undefined ||
      namespace === undefined ||
      claim === "" ||
      namespace === ""
    ) {
      return null;
    }
    const volume = snapshot?.volumes.find(
      (entry) => entry.claim === claim && entry.namespace === namespace
    );
    if (volume === undefined) {
      return h.section
        .class("storage-detail")
        .attrs({ "aria-label": "Selected volume" })
        .children(
          h.h2.children(`${namespace}/${claim}`),
          h.p
            .attr("role", "status")
            .children("This claim is not in the current observed sample.")
        );
    }
    const selected = AsyncResult.match(h.queries.history, {
      onFailure: () =>
        h.p.attr("role", "alert").children("Volume history query failed."),
      onInitial: () =>
        h.p.attr("role", "status").children("Loading 24-hour usage history…"),
      onSuccess: ({ value }) => {
        if (value.state === "no-samples") {
          return h.p
            .attr("role", "status")
            .children("No historical samples for this observed claim.");
        }
        if (value.state !== "ok") {
          return h.p
            .attr(
              value.state === "denied" || value.state === "failed"
                ? "role"
                : "role",
              value.state === "denied" || value.state === "failed"
                ? "alert"
                : "status"
            )
            .children(
              {
                denied: "Metrics access denied.",
                failed: "History response could not be read.",
                unavailable: "Metrics history unavailable.",
              }[value.state]
            );
        }
        return Sparkline(h, {
          format: formatBytes,
          hoverAt,
          label: "Used bytes over the last 24 hours",
          onHover,
          points: value.points,
          state: {
            _tag: "ok",
            readings: value.points.map(({ value: bytes }) => bytes),
          },
        });
      },
    });
    return h.section
      .class("storage-detail")
      .attrs({ "aria-labelledby": "storage-detail-title" })
      .children(
        h.div
          .class("storage-detail-heading")
          .children(
            h.div.children(
              h.span.class("storage-eyebrow").children("OBSERVED VOLUME"),
              h.h2
                .attr("id", "storage-detail-title")
                .children(`${namespace}/${claim}`)
            ),
            h.button
              .attrs({ type: "button" })
              .on("click", StorageMessage.ClearSelection())
              .children("Close detail")
          ),
        h.p.children(
          "History is the maximum kubelet used-bytes sample across scrape nodes; repeated samples are never summed."
        ),
        selected
      );
  }
);
