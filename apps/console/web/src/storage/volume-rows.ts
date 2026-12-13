import type { StorageObservation, StorageVolume } from "@homelab/api/storage";

import { AppRoute } from "../registry/routes.ts";
import {
  formatBytes,
  observedAtOf,
  utilizationLabel,
  valueOf,
} from "./storage-format.ts";
import {
  observationOf,
  StoragePageDef,
  utilizationOf,
} from "./storage-page-def.ts";

const Growth = StoragePageDef.fragment(
  (h, observation: StorageObservation | undefined) => {
    const growth = observation?.growthBytes24h;
    if (growth === undefined || growth._tag === "missing") {
      return h.span.class("storage-muted").children("No 24h comparison");
    }
    if (growth._tag === "failed") {
      return h.span.attr("role", "status").children("Growth query failed");
    }
    let direction = "no change";
    let sign = "";
    if (growth.value > 0) {
      direction = "increase";
      sign = "+";
    } else if (growth.value < 0) {
      direction = "decrease";
      sign = "−";
    }
    return h.span
      .attrs({
        "aria-label": `${direction} ${formatBytes(Math.abs(growth.value))} over 24 hours`,
      })
      .children(sign, formatBytes(Math.abs(growth.value)), " / 24h");
  }
);

const NodeLabel = StoragePageDef.fragment(
  (
    h,
    props: {
      readonly machine: string | undefined;
      readonly nodes: readonly string[];
    }
  ) => {
    if (props.machine !== undefined) {
      return h.a
        .attr(
          "href",
          AppRoute.Machine.href({ params: { name: props.machine } })
        )
        .children(props.machine);
    }
    if (props.nodes.length > 1) {
      return `Multiple observed nodes (${props.nodes.length}) · not summed`;
    }
    return props.nodes[0] ?? "Node unavailable";
  }
);

export const VolumeRows = StoragePageDef.fragment(
  (
    h,
    props: {
      readonly volumes: readonly StorageVolume[];
      readonly machines: ReadonlySet<string>;
      readonly selectedNamespace: string | undefined;
      readonly selectedClaim: string | undefined;
    }
  ) => {
    const renderCells = (volume: StorageVolume) => {
      const observation = observationOf(volume);
      const nodes = [
        ...new Set(
          volume.observations.flatMap(({ node }) =>
            node === null ? [] : [node]
          )
        ),
      ];
      const machine =
        nodes.length === 1 && props.machines.has(nodes[0] ?? "")
          ? nodes[0]
          : undefined;
      const href = AppRoute.Storage.href({
        search: { claim: volume.claim, namespace: volume.namespace },
      });
      const selected =
        props.selectedNamespace === volume.namespace &&
        props.selectedClaim === volume.claim;
      const percent = utilizationOf(
        observation ?? {
          available: { _tag: "missing" },
          capacity: { _tag: "missing" },
          growthBytes24h: { _tag: "missing" },
          lastObservedAt: { _tag: "missing" },
          node: null,
          used: { _tag: "missing" },
        }
      );
      return { href, machine, nodes, observation, percent, selected };
    };
    const desktop = props.volumes.map((volume) => {
      const { href, machine, nodes, observation, percent, selected } =
        renderCells(volume);
      return h.tr
        .key(`${volume.namespace}/${volume.claim}`)
        .attrs({ "aria-selected": selected ? "true" : undefined })
        .children(
          h.th
            .attr("scope", "row")
            .children(
              h.a
                .attr("href", href)
                .children(`${volume.namespace}/${volume.claim}`)
            ),
          h.td.children(NodeLabel(h, { machine, nodes })),
          h.td
            .class("storage-number")
            .children(
              valueOf(observation?.used ?? { _tag: "missing" }, "used")
            ),
          h.td
            .class("storage-number")
            .children(
              valueOf(
                observation?.available ?? { _tag: "missing" },
                "available"
              )
            ),
          h.td
            .class("storage-number")
            .children(
              valueOf(observation?.capacity ?? { _tag: "missing" }, "capacity")
            ),
          h.td.children(
            h.div.class("storage-utilization").children(
              percent === undefined
                ? h.span
                    .attr("role", "status")
                    .children(utilizationLabel(observation))
                : h.progress.attrs({
                    "aria-label": `${percent.toFixed(1)} percent used`,
                    max: "100",
                    value: String(percent),
                  }),
              h.span.children(utilizationLabel(observation))
            )
          ),
          h.td.children(Growth(h, observation)),
          h.td
            .class("storage-observed-at")
            .children(
              observedAtOf(observation?.lastObservedAt ?? { _tag: "missing" })
            )
        );
    });
    const mobile = props.volumes.map((volume) => {
      const { href, machine, nodes, observation, percent, selected } =
        renderCells(volume);
      return h.article
        .key(`${volume.namespace}/${volume.claim}`)
        .class("storage-card")
        .attrs({ "aria-current": selected ? "true" : undefined })
        .children(
          h.h2.children(
            h.a
              .attr("href", href)
              .children(`${volume.namespace}/${volume.claim}`)
          ),
          h.p
            .class("storage-card-node")
            .children(NodeLabel(h, { machine, nodes })),
          h.div.class("storage-utilization").children(
            percent === undefined
              ? h.span
                  .attr("role", "status")
                  .children(utilizationLabel(observation))
              : h.progress.attrs({
                  "aria-label": `${percent.toFixed(1)} percent used`,
                  max: "100",
                  value: String(percent),
                }),
            h.span.children(utilizationLabel(observation))
          ),
          h.dl.children(
            h.dt.children("Used"),
            h.dd.children(
              valueOf(observation?.used ?? { _tag: "missing" }, "used")
            ),
            h.dt.children("Available"),
            h.dd.children(
              valueOf(
                observation?.available ?? { _tag: "missing" },
                "available"
              )
            ),
            h.dt.children("Capacity"),
            h.dd.children(
              valueOf(observation?.capacity ?? { _tag: "missing" }, "capacity")
            ),
            h.dt.children("Change"),
            h.dd.children(Growth(h, observation)),
            h.dt.children("Observed"),
            h.dd.children(
              observedAtOf(observation?.lastObservedAt ?? { _tag: "missing" })
            )
          )
        );
    });
    return [
      h.div.class("storage-table-wrap").children(
        h.table
          .class("storage-table")
          .attrs({ "aria-label": "Observed volumes" })
          .children(
            h.thead.children(
              h.tr.children(
                ...(
                  [
                    "Claim",
                    "Machine",
                    "Used",
                    "Available",
                    "Capacity",
                    "Utilization",
                    "24h change",
                    "Observed",
                  ] as const
                ).map((label) => h.th.attrs({ scope: "col" }).children(label))
              )
            ),
            h.tbody.children(desktop)
          )
      ),
      h.div.class("storage-mobile").children(mobile),
    ];
  }
);
