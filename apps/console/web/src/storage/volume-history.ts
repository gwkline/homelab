import type { StorageSnapshot } from "@homelab/api/storage";
import { TimeSeriesChart } from "@homelab/design/TimeSeriesChart";
import { AsyncResult } from "effect/reactivity";

import { AppRoute } from "../registry/routes.ts";
import { formatBytes } from "./storage-format.ts";
import { StorageMessage, StoragePageDef } from "./storage-page-def.ts";

const Page = StoragePageDef;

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
            failed: "History response could not be read. Reload to retry.",
            "no-samples": "No historical samples for this scope.",
            unavailable: "Metrics history unavailable. Reload to retry.",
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
            : `${namespace}/${claim} · node ${node}`;
        return TimeSeriesChart(h, {
          format: formatBytes,
          hoverAt,
          onHover: (at) => onHover(at),
          series: [{ label: subject, points: value.points }],
          subject: `Volume usage in bytes over ${range}`,
        });
      },
    });
    const selectedNodes = [
      ...new Set(
        volume === undefined
          ? []
          : volume.observations.flatMap(({ node: name }) =>
              name === null ? [] : [name]
            )
      ),
    ].toSorted();
    return h.section
      .class("storage-detail")
      .attrs({ "aria-labelledby": "storage-detail-title" })
      .children(
        h.div.class("storage-detail-heading").children(
          h.div.children(
            h.span
              .class("storage-eyebrow")
              .children(`APPLICATION VOLUME · ${range}`),
            h.h2
              .attrs({ id: "storage-detail-title" })
              .children(`${namespace}/${claim}`),
            node
              ? h.p.children(
                  "Machine · ",
                  h.a
                    .attrs({
                      href: AppRoute.Machine.href({ params: { name: node } }),
                    })
                    .children(node)
                )
              : h.p.children(
                  `Highest reading across machines (${selectedNodes.length || "count unknown"}).`
                )
          ),
          h.button
            .class("button", "button-secondary", "button-sm")
            .attrs({ type: "button" })
            .on("click", StorageMessage.ClearSelection())
            .children("Close detail")
        ),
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
