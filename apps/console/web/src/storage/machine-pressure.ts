import type {
  StorageRange,
  StorageSnapshot,
  StorageTrends,
} from "@homelab/api/storage";

import { AppRoute } from "../registry/routes.ts";
import { formatBytes } from "./storage-number-format.ts";
import {
  fastestChangeOf,
  observationOf,
  StoragePageDef,
  utilizationOf,
} from "./storage-page-def.ts";

const observedNumber = (value: {
  readonly _tag: string;
  readonly value?: number;
}) => (value._tag === "observed" ? value.value : undefined);

const Page = StoragePageDef;

export const MachinePressure = Page.fragment(
  (
    h,
    props: {
      readonly snapshot: StorageSnapshot;
      readonly trends: StorageTrends | null;
      readonly range: StorageRange;
    }
  ) => {
    const byNode = new Map<
      string,
      {
        readonly volume: StorageSnapshot["volumes"][number];
        readonly percent: number;
      }
    >();
    for (const volume of props.snapshot.volumes) {
      for (const observation of volume.observations) {
        if (observation.node === null) {
          continue;
        }
        const percent = utilizationOf(observation);
        if (percent === undefined) {
          continue;
        }
        const old = byNode.get(observation.node);
        if (old === undefined || percent > old.percent) {
          byNode.set(observation.node, { percent, volume });
        }
      }
    }
    const rows = [...byNode].toSorted(
      ([a, x], [b, y]) => y.percent - x.percent || a.localeCompare(b)
    );
    return rows.length === 0
      ? null
      : h.section
          .class("storage-pressure")
          .attrs({ "aria-labelledby": "storage-pressure-title" })
          .children(
            h.div
              .class("storage-pressure-heading")
              .children(
                h.div.children(
                  h.h2
                    .attr("id", "storage-pressure-title")
                    .children("Fullest volume by machine"),
                  h.p.children(
                    "These are app volumes. Several can share one physical disk."
                  )
                )
              ),
            h.div.class("storage-pressure-list").children(
              rows.map(([node, row]) => {
                const observation = observationOf(row.volume, node);
                const used = observedNumber(
                  observation?.used ?? { _tag: "missing" }
                );
                const available = observedNumber(
                  observation?.available ?? { _tag: "missing" }
                );
                const growth =
                  props.trends === null
                    ? undefined
                    : fastestChangeOf(row.volume, props.trends.series, node)
                        ?.change.bytes;
                const href = AppRoute.Storage.href({
                  search: {
                    claim: row.volume.claim,
                    namespace: row.volume.namespace,
                    node,
                    range: props.range,
                  },
                });
                return h.article
                  .key(node)
                  .class("storage-pressure-row")
                  .children(
                    h.div
                      .class("storage-pressure-label")
                      .children(
                        h.strong.children(node),
                        h.a
                          .attrs({ href })
                          .children(
                            `${row.volume.namespace}/${row.volume.claim}`
                          )
                      ),
                    h.progress.attrs({
                      "aria-label": `${node}, ${row.volume.namespace}/${row.volume.claim}: ${row.percent.toFixed(1)} percent used`,
                      max: "100",
                      value: String(row.percent),
                    }),
                    h.strong
                      .class("storage-pressure-percent")
                      .children(`${row.percent.toFixed(1)}%`),
                    h.p.children(
                      h.strong.children(
                        available === undefined
                          ? "Free space unavailable"
                          : `${formatBytes(available)} free`
                      ),
                      ` · ${used === undefined ? "Used unavailable" : `${formatBytes(used)} used`}${growth === undefined ? "" : ` · ${growth > 0 ? "+" : ""}${formatBytes(growth)} over ${props.range}`}`
                    )
                  );
              })
            )
          );
  }
);
