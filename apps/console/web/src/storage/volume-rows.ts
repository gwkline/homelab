import type {
  StorageRange,
  StorageTrendSeries,
  StorageVolume,
} from "@homelab/api/storage";

import { AppRoute } from "../registry/routes.ts";
import type { SharedDisk } from "./shared-disk.ts";
import { volumeKey } from "./shared-disk.ts";
import { observedAtOf, utilizationLabel, valueOf } from "./storage-format.ts";
import {
  fastestChangeOf,
  observationOf,
  StoragePageDef,
  utilizationOf,
} from "./storage-page-def.ts";
import { volumeLink } from "./volume-link.ts";
import { Growth, NodeLabel } from "./volume-renderers.ts";

const Page = StoragePageDef;
export const VolumeRows = Page.fragment(
  (
    h,
    props: {
      readonly duplicateUsageByVolume: ReadonlyMap<string, unknown>;
      readonly machines: ReadonlySet<string>;
      readonly range: StorageRange;
      readonly selectedClaim: string | undefined;
      readonly selectedNamespace: string | undefined;
      readonly selectedNode: string | undefined;
      readonly sharedDisks: ReadonlyMap<string, SharedDisk>;
      readonly trends: readonly StorageTrendSeries[];
      readonly volumes: readonly StorageVolume[];
    }
  ) => {
    const cellsFor = (volume: StorageVolume) => {
      const observation = observationOf(volume, props.selectedNode);
      const nodes = [
        ...new Set(
          volume.observations.flatMap(({ node }) =>
            node === null ? [] : [node]
          )
        ),
      ];
      const displayNodes =
        props.selectedNode === undefined ? nodes : [props.selectedNode];
      const machine =
        displayNodes.length === 1 && props.machines.has(displayNodes[0] ?? "")
          ? displayNodes[0]
          : undefined;
      const fastest = fastestChangeOf(volume, props.trends, props.selectedNode);
      const href = volumeLink(
        h.props.route,
        volume,
        props.selectedNode ?? fastest?.series.node ?? undefined
      );
      const selected =
        props.selectedNamespace === volume.namespace &&
        props.selectedClaim === volume.claim &&
        (props.selectedNode === undefined ||
          nodes.includes(props.selectedNode));
      const key = volumeKey(volume);
      const sharedLabel = () =>
        h.span.class("storage-shared-disk").children("Shared disk");
      return {
        capacity: [
          valueOf(observation?.capacity ?? { _tag: "missing" }, "capacity"),
          props.sharedDisks.has(key) ? sharedLabel() : null,
        ],
        href,
        machine,
        nodes: displayNodes,
        observation,
        selected,
        used: [
          valueOf(observation?.used ?? { _tag: "missing" }, "used"),
          props.duplicateUsageByVolume.has(key) ? sharedLabel() : null,
        ],
      };
    };
    const desktop = props.volumes.map((volume) => {
      const { capacity, href, machine, nodes, observation, selected, used } =
        cellsFor(volume);
      const percent =
        observation === undefined ? undefined : utilizationOf(observation);
      return h.tr
        .key(`${volume.namespace}/${volume.claim}`)
        .attrs({ "aria-selected": selected ? "true" : undefined })
        .children(
          h.th.attrs({ scope: "row" }).children(
            h.a.attrs({ href }).children(`${volume.namespace}/${volume.claim}`),
            h.a
              .class("storage-namespace-link")
              .attrs({
                href: AppRoute.Namespace.href({
                  params: { namespace: volume.namespace },
                }),
              })
              .children("Namespace")
          ),
          h.td.children(NodeLabel(h, { machine, nodes })),
          h.td.class("storage-number").children(used),
          h.td
            .class("storage-number")
            .children(
              valueOf(
                observation?.available ?? { _tag: "missing" },
                "available"
              )
            ),
          h.td.class("storage-number").children(capacity),
          h.td.children(
            h.div.class("storage-utilization").children(
              percent === undefined
                ? null
                : h.progress.attrs({
                    "aria-label": `${percent.toFixed(1)} percent used`,
                    max: "100",
                    value: String(percent),
                  }),
              h.span.children(utilizationLabel(observation))
            )
          ),
          h.td.children(
            Growth(h, {
              machines: props.machines,
              node: props.selectedNode,
              range: props.range,
              trends: props.trends,
              volume,
            })
          ),
          h.td
            .class("storage-observed-at")
            .children(
              observedAtOf(observation?.lastObservedAt ?? { _tag: "missing" })
            )
        );
    });
    const mobile = props.volumes.map((volume) => {
      const { capacity, href, machine, nodes, observation, selected, used } =
        cellsFor(volume);
      const percent =
        observation === undefined ? undefined : utilizationOf(observation);
      return h.article
        .key(`${volume.namespace}/${volume.claim}`)
        .class("storage-card")
        .attrs({ "aria-current": selected ? "true" : undefined })
        .children(
          h.h2.children(
            h.a.attrs({ href }).children(`${volume.namespace}/${volume.claim}`)
          ),
          h.p.class("storage-card-scope").children(
            h.a
              .attrs({
                href: AppRoute.Namespace.href({
                  params: { namespace: volume.namespace },
                }),
              })
              .children(`Namespace: ${volume.namespace}`)
          ),
          h.p
            .class("storage-card-node")
            .children(NodeLabel(h, { machine, nodes })),
          h.div.class("storage-utilization").children(
            percent === undefined
              ? null
              : h.progress.attrs({
                  "aria-label": `${percent.toFixed(1)} percent used`,
                  max: "100",
                  value: String(percent),
                }),
            h.span.children(utilizationLabel(observation))
          ),
          h.dl.children(
            h.dt.children("Used"),
            h.dd.children(used),
            h.dt.children("Available"),
            h.dd.children(
              valueOf(
                observation?.available ?? { _tag: "missing" },
                "available"
              )
            ),
            h.dt.children("Capacity"),
            h.dd.children(capacity),
            h.dt.children(`Change · ${props.range}`),
            h.dd.children(
              Growth(h, {
                machines: props.machines,
                node: props.selectedNode,
                range: props.range,
                trends: props.trends,
                volume,
              })
            ),
            h.dt.children("Observed"),
            h.dd.children(
              observedAtOf(observation?.lastObservedAt ?? { _tag: "missing" })
            )
          )
        );
    });
    return [
      h.div.class("storage-table-wrap").children(
        // ui-table: The desktop measurement grid shares its observation and selection with phone cards.
        h.table
          .class("storage-table")
          .attrs({ "aria-label": "Application volumes" })
          .children(
            h.thead.children(
              h.tr.children(
                ...(
                  [
                    "Volume",
                    "Machine",
                    "Used",
                    "Available",
                    "Capacity",
                    "% used",
                    `Change · ${props.range}`,
                    "Sample time",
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
