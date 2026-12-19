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
            ? `${namespace}/${claim} · maximum matching node sample`
            : `${namespace}/${claim} · node ${node}`;
        return TimeSeriesChart(h, {
          format: formatBytes,
          hoverAt,
          onHover: (at) => onHover(at),
          series: [{ label: subject, points: value.points }],
          subject: `Kubelet-reported used bytes over ${range}`,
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
            h.span.class("storage-eyebrow").children("FILESYSTEM OBSERVATION"),
            h.h2
              .attrs({ id: "storage-detail-title" })
              .children(`${namespace}/${claim}`),
            node
              ? h.p.children(
                  "Node scope: ",
                  h.a
                    .attrs({
                      href: AppRoute.Machine.href({ params: { name: node } }),
                    })
                    .children(node)
                )
              : h.p.children(
                  `Node scope: maximum sample across ${selectedNodes.length || "unknown"} observed nodes; not summed.`
                )
          ),
          h.button
            .class("button", "button-secondary", "button-sm")
            .attrs({ type: "button" })
            .on("click", StorageMessage.ClearSelection())
            .children("Close detail")
        ),
        h.p.children(
          "This metric has namespace, claim-name, and node labels but no stable PVC UID. If a claim is replaced with the same labels, the metric cannot identify that boundary; interpret changes as filesystem-stat series changes."
        ),
        h.p.children(
          "Chart points and hover readouts use the actual metric sample timestamps."
        ),
        selected
      );
  }
);
