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
          h.h3.children("Filesystem capacity"),
          h.ul.children(
            ...filesystems.map((filesystem) =>
              h.li.children(
                `${filesystem.label}: used ${measurementValue(filesystem)} · free ${filesystem.complete && filesystem.freeBytes !== null ? formatBytes(filesystem.freeBytes) : "Unknown"} · capacity ${filesystem.complete && filesystem.capacityBytes !== null ? formatBytes(filesystem.capacityBytes) : "Unknown"}`
              )
            )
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
