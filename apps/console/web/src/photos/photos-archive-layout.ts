import type { TimeBucket } from "@homelab/api/photos";

import type { ArchiveState } from "./photos-archive.ts";
import {
  estimateBucketHeight,
  groupBucketsByYear,
  interpolatedHeight,
  overview,
} from "./photos-layout.ts";
import { rowsFor } from "./photos-month-rows.ts";
import type { MonthRows } from "./photos-month-rows.ts";

export interface ArchiveBlock {
  readonly count: number;
  readonly height: number;
  readonly key: string;
  readonly month: MonthRows | null;
  readonly top: number;
}

export const archiveLayout = (
  buckets: readonly (typeof TimeBucket.Type)[],
  state: ArchiveState
) => {
  const { entries, viewport, zoom } = state;
  const rowHeight = interpolatedHeight(viewport.width, zoom, state.zoomOffset);
  const groups =
    zoom === "years"
      ? groupBucketsByYear(buckets).map(({ count, year }) => ({
          count,
          timeBucket: year,
        }))
      : buckets;
  let height = 0;
  const blocks = groups.map(({ count, timeBucket }): ArchiveBlock => {
    const items = entries[timeBucket]?.items;
    const month =
      items && !overview(zoom)
        ? rowsFor(items, viewport.width, rowHeight)
        : null;
    const block = {
      count: items?.length ?? count,
      height:
        month?.height ??
        estimateBucketHeight(count, viewport.width, zoom, rowHeight),
      key: timeBucket,
      month,
      top: height,
    };
    height += block.height;
    return block;
  });
  return { blocks, height };
};
