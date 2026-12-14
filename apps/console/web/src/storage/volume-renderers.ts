import type {
  StorageRange,
  StorageTrendSeries,
  StorageVolume,
} from "@homelab/api/storage";

import { AppRoute } from "../registry/routes.ts";
import { formatBytes } from "./storage-format.ts";
import { fastestChangeOf, StoragePageDef } from "./storage-page-def.ts";

const Page = StoragePageDef;

export const Growth = Page.fragment(
  (
    h,
    props: {
      readonly machines: ReadonlySet<string>;
      readonly node: string | undefined;
      readonly range: StorageRange;
      readonly trends: readonly StorageTrendSeries[];
      readonly volume: StorageVolume;
    }
  ) => {
    const fastest = fastestChangeOf(props.volume, props.trends, props.node);
    if (fastest === undefined) {
      return h.span
        .class("storage-muted")
        .attrs({ role: "status" })
        .children("No comparable samples");
    }
    const { series, change } = fastest;
    let sign = "";
    if (change.bytes > 0) {
      sign = "+";
    }
    if (change.bytes < 0) {
      sign = "−";
    }
    const percent =
      change.percent === null
        ? " · percent unavailable (zero baseline)"
        : ` · ${change.percent > 0 ? "+" : ""}${change.percent.toFixed(1)}% of starting used bytes`;
    const sampleTimes = `${new Date(change.firstAt).toISOString()} to ${new Date(change.lastAt).toISOString()}`;
    const machine =
      series.node !== null && props.machines.has(series.node)
        ? series.node
        : undefined;
    const scopeHref = AppRoute.Storage.href({
      search: {
        claim: props.volume.claim,
        namespace: props.volume.namespace,
        node: series.node ?? undefined,
        range: props.range,
      },
    });
    return h.span
      .attrs({
        title: `Samples ${sampleTimes}; ${series.node === null ? "node unknown" : `node ${series.node}`}. Percent is relative to the first used-bytes sample.`,
      })
      .children(
        h.span
          .attrs({
            "aria-label": `${sign}${formatBytes(Math.abs(change.bytes))} over ${props.range}${percent}; samples ${sampleTimes}; ${series.node === null ? "node unavailable" : `node ${series.node}`}`,
          })
          .children(
            sign,
            formatBytes(Math.abs(change.bytes)),
            " / ",
            props.range,
            percent
          ),
        " · ",
        h.a
          .attrs({ href: scopeHref })
          .children(series.node ?? "Node unavailable"),
        machine === undefined
          ? null
          : [
              " · ",
              h.a
                .attrs({
                  href: AppRoute.Machine.href({ params: { name: machine } }),
                })
                .children("Machine"),
            ]
      );
  }
);

export const NodeLabel = Page.fragment(
  (
    h,
    props: {
      readonly machine: string | undefined;
      readonly nodes: readonly string[];
    }
  ) => {
    if (props.machine !== undefined) {
      return h.a
        .attrs({
          href: AppRoute.Machine.href({ params: { name: props.machine } }),
        })
        .children(props.machine);
    }
    if (props.nodes.length > 1) {
      return `Multiple observed nodes (${props.nodes.length}) · not summed`;
    }
    return props.nodes[0] ?? "Node unavailable";
  }
);
