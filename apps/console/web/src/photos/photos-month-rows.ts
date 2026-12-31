import type { BucketAsset } from "@homelab/api/photos";

import {
  bucketPadding,
  headingHeight,
  packJustifiedRows,
  rowGap,
  targetHeight,
} from "./photos-layout.ts";
import type { JustifiedRow, ZoomLevel } from "./photos-layout.ts";

export interface Row {
  readonly day: string | null;
  readonly height: number;
  readonly row: JustifiedRow<BucketAsset> | null;
  readonly top: number;
}

export interface MonthRows {
  readonly height: number;
  readonly indices: ReadonlyMap<string, number>;
  readonly photos: ReadonlyMap<string, Row>;
  readonly rows: readonly Row[];
}

const layoutCache = new WeakMap<
  readonly BucketAsset[],
  Map<string, MonthRows>
>();

export const rowsFor = (
  items: readonly BucketAsset[],
  width: number,
  zoom: ZoomLevel
): MonthRows => {
  let layouts = layoutCache.get(items);
  if (!layouts) {
    layouts = new Map();
    layoutCache.set(items, layouts);
  }
  const cacheKey = `${width}:${zoom}`;
  const cached = layouts.get(cacheKey);
  if (cached) {
    return cached;
  }
  const photos = new Map<string, Row>();
  const rows: Row[] = [];
  let top = headingHeight;
  for (const [day, assets] of Map.groupBy(items, ({ takenAt }) =>
    takenAt.slice(0, 10)
  )) {
    rows.push({ day, height: headingHeight, row: null, top });
    top += headingHeight;
    for (const row of packJustifiedRows(
      assets,
      width,
      targetHeight(width, zoom),
      rowGap
    )) {
      const positioned = { day: null, height: row.height, row, top };
      rows.push(positioned);
      for (const photo of row.items) {
        photos.set(photo.id, positioned);
      }
      top += row.height + rowGap;
    }
  }
  const indices = new Map(items.map((item, index) => [item.id, index]));
  const layout = { height: top + bucketPadding, indices, photos, rows };
  if (layouts.size === 6) {
    layouts.clear();
  }
  layouts.set(cacheKey, layout);
  return layout;
};
