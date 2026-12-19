import type { LocalDiskMeasurement } from "@homelab/api/local-disk";
import type { StorageRange } from "@homelab/api/storage";
import { TimeSeriesChart } from "@homelab/design/TimeSeriesChart";
import type { SeriesPoint } from "@homelab/domain/series";
import type { Html } from "effect/ui/html";

import { measurementValue } from "./local-disk-projections.ts";
import { formatBytes } from "./storage-number-format.ts";

export const FilesystemCapacity = <M>(
  h: Html.H<M>,
  filesystems: readonly LocalDiskMeasurement[],
  series: readonly {
    readonly label: string;
    readonly points: readonly SeriesPoint[];
  }[],
  hoverAt: number | null,
  range: StorageRange,
  onHover: (at: number | null) => M
) =>
  filesystems.length === 0
    ? null
    : h.section
        .attrs({ "aria-label": "Observed filesystem capacity" })
        .children(
          h.h3.children(`Filesystem capacity · ${range}`),
          h.div.class("storage-pressure-list").children(
            ...filesystems.map((filesystem) => {
              const {
                capacityBytes: capacity,
                usedBytes: used,
                freeBytes: free,
                complete,
                label,
              } = filesystem;
              const percent =
                complete &&
                capacity !== null &&
                capacity > 0 &&
                used !== null &&
                used >= 0 &&
                used <= capacity
                  ? (used / capacity) * 100
                  : undefined;
              return h.div.class("storage-pressure-row").children(
                h.strong.children(label),
                percent === undefined
                  ? null
                  : h.progress.attrs({
                      "aria-label": `${label} space used`,
                      max: "100",
                      value: String(percent),
                    }),
                h.strong.children(
                  percent === undefined
                    ? "Usage unknown"
                    : `${percent.toFixed(1)}%`
                ),
                h.p.children(
                  `${measurementValue(filesystem)} used · ${complete && free !== null ? formatBytes(free) : "Unknown"} free · ${complete && capacity !== null ? formatBytes(capacity) : "Unknown"} capacity`
                )
              );
            })
          ),
          TimeSeriesChart(h, {
            format: formatBytes,
            hoverAt,
            onHover,
            series,
            subject: `Filesystem used bytes over ${range}`,
            unavailable:
              series.length === 0
                ? "No filesystem history samples in this period."
                : undefined,
          })
        );
