import type {
  StorageRange,
  StorageTrendSeries,
  StorageVolume,
} from "@homelab/api/storage";

import { formatBytes } from "./storage-format.ts";
import { fastestChangeOf, StoragePageDef } from "./storage-page-def.ts";
import { volumeLink } from "./volume-link.ts";

const Page = StoragePageDef;

export const Growth = Page.fragment(
  (
    h,
    props: {
      readonly node: string | null;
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
        : ` · ${change.percent > 0 ? "+" : ""}${change.percent.toFixed(1)}%`;
    const sampleTimes = `${new Date(change.firstAt).toISOString()} to ${new Date(change.lastAt).toISOString()}`;
    const label = `${sign}${formatBytes(Math.abs(change.bytes))}${percent}`;
    const scopeHref = volumeLink(
      h.props.route,
      props.volume,
      series.node ?? undefined,
      "volume-row"
    );
    return h.span
      .attrs({
        title: `Samples ${sampleTimes}; ${series.node === null ? "node unknown" : `node ${series.node}`}. Percent is relative to the first used-bytes sample.`,
      })
      .children(
        h.a
          .attrs({
            "aria-label": `${label} over ${props.range}, samples ${sampleTimes}, ${series.node ?? "unknown machine"}`,
            href: scopeHref,
          })
          .children(label)
      );
  }
);
