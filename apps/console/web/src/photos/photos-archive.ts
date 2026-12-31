import { BucketAsset } from "@homelab/api/photos";
import type { TimeBucket } from "@homelab/api/photos";
import { Schema } from "effect";

import {
  bucketPadding,
  estimateBucketHeight,
  groupBucketsByYear,
  headingHeight,
  inWindow,
  packJustifiedRows,
  rowGap,
  targetHeight,
  ZoomLevel,
} from "./photos-layout.ts";
import type { JustifiedRow } from "./photos-layout.ts";

export const Viewport = Schema.Struct({
  height: Schema.Finite,
  top: Schema.Finite,
  width: Schema.Finite,
});
export type Viewport = typeof Viewport.Type;

const BucketState = Schema.Struct({
  items: Schema.NullOr(Schema.Array(BucketAsset)),
  retry: Schema.Finite,
  unavailable: Schema.Boolean,
});

export const ArchiveState = Schema.Struct({
  entries: Schema.Record(Schema.String, BucketState),
  scope: Schema.String,
  scroll: Schema.NullOr(
    Schema.Struct({ sequence: Schema.Finite, top: Schema.Finite })
  ),
  selected: Schema.NullOr(Schema.String),
  viewerStep: Schema.NullOr(
    Schema.Struct({ delta: Schema.Literals([-1, 1]), key: Schema.String })
  ),
  viewport: Viewport,
  zoom: ZoomLevel,
});
export type ArchiveState = typeof ArchiveState.Type;

export const ArchiveFocus = Schema.Struct({
  id: Schema.NullOr(Schema.String),
  y: Schema.Finite,
});
export type ArchiveFocus = typeof ArchiveFocus.Type;

export const initialArchive = (
  scope: string,
  zoom: ZoomLevel
): ArchiveState => ({
  entries: {},
  scope,
  scroll: null,
  selected: null,
  viewerStep: null,
  viewport: { height: 720, top: 0, width: 320 },
  zoom,
});

interface Row {
  readonly day: string | null;
  readonly height: number;
  readonly row: JustifiedRow<BucketAsset> | null;
  readonly top: number;
}

interface MonthRows {
  readonly height: number;
  readonly indices: ReadonlyMap<string, number>;
  readonly photos: ReadonlyMap<string, Row>;
  readonly rows: readonly Row[];
}

const layoutCache = new WeakMap<
  readonly BucketAsset[],
  {
    readonly layout: MonthRows;
    readonly width: number;
    readonly zoom: ZoomLevel;
  }
>();
const monthCacheLimit = 48;

const rowsFor = (
  items: readonly BucketAsset[],
  width: number,
  zoom: ZoomLevel
): MonthRows => {
  const cached = layoutCache.get(items);
  if (cached?.width === width && cached.zoom === zoom) {
    return cached.layout;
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
  layoutCache.set(items, { layout, width, zoom });
  return layout;
};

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
      items && zoom !== "years" && zoom !== "months"
        ? rowsFor(items, viewport.width, zoom)
        : null;
    const block = {
      count: items?.length ?? count,
      height:
        month?.height ?? estimateBucketHeight(count, viewport.width, zoom),
      key: timeBucket,
      month,
      top: height,
    };
    height += block.height;
    return block;
  });
  return { blocks, height };
};

export const blockAt = (blocks: readonly ArchiveBlock[], top: number) =>
  inWindow(blocks, top, top + 1)[0] ?? blocks.at(-1);

export const activeBlock = (
  blocks: readonly ArchiveBlock[],
  state: ArchiveState
) =>
  blocks.find(({ key }) => key === state.selected) ??
  blockAt(blocks, state.viewport.top);

const touchMonth = (state: ArchiveState, key: string | undefined) => {
  const entry = key === undefined ? undefined : state.entries[key];
  return key !== undefined && entry?.items
    ? updateMonth(state.entries, key, entry)
    : state.entries;
};

export const moveViewport = (
  state: ArchiveState,
  viewport: Viewport,
  buckets: readonly (typeof TimeBucket.Type)[]
): ArchiveState => {
  const moved = Math.abs(state.viewport.top - viewport.top) > 1;
  const next = { ...state, selected: moved ? null : state.selected, viewport };
  if (!moved || state.zoom === "years" || state.zoom === "months") {
    return next;
  }
  const key = blockAt(archiveLayout(buckets, next).blocks, viewport.top)?.key;
  return { ...next, entries: touchMonth(state, key) };
};

const photoAnchor = (block: ArchiveBlock, id: string | null, y: number) => {
  const row = id === null ? undefined : block.month?.photos.get(id);
  if (row === undefined || id === null) {
    return null;
  }
  return {
    fraction: (y - block.top - row.top) / row.height,
    id,
  };
};

const anchorOffset = (
  origin: ArchiveBlock,
  target: ArchiveBlock,
  focus: ArchiveFocus,
  local: number
) => {
  const focal =
    origin.month && inWindow(origin.month.rows, local, local + 1)[0];
  const id = focus.id ?? (focal ? (focal.row?.items[0]?.id ?? null) : null);
  const photo = photoAnchor(origin, id, origin.top + local);
  const row = photo ? target.month?.photos.get(photo.id) : undefined;
  if (row && photo) {
    return row.top + row.height * photo.fraction;
  }
  return target.key === origin.key ? Math.min(local, target.height - 1) : 0;
};

const zoomFocusY = (state: ArchiveState, height: number, y: number) =>
  (state.zoom === "years" || state.zoom === "months") &&
  state.viewport.top + y >= height
    ? 0
    : y;

export const reposition = (
  buckets: readonly (typeof TimeBucket.Type)[],
  previous: ArchiveState,
  next: ArchiveState,
  focus: ArchiveFocus,
  jump: string | null
): ArchiveState => {
  const before = archiveLayout(buckets, previous);
  const after = archiveLayout(buckets, next);
  const focusY = zoomFocusY(previous, before.height, focus.y);
  const origin = blockAt(before.blocks, previous.viewport.top + focusY);
  const requested =
    jump ?? (previous.zoom === next.zoom ? next.selected : null);
  const key = requested ?? origin?.key ?? "";
  const target = after.blocks.find(
    (block) => block.key.startsWith(key) || key.startsWith(block.key)
  );
  if (!target) {
    return next;
  }
  const offset =
    requested || !origin
      ? 0
      : anchorOffset(
          origin,
          target,
          focus,
          previous.viewport.top + focusY - origin.top
        );
  const desired = target.top + offset - focusY;
  const top = Math.max(
    0,
    Math.min(after.height - next.viewport.height, desired)
  );
  const selected = requested && top < target.top ? target.key : null;
  const entries =
    jump || previous.zoom !== next.zoom
      ? touchMonth(next, target.key)
      : next.entries;
  if (top === next.viewport.top) {
    return { ...next, entries, selected };
  }
  return {
    ...next,
    entries,
    scroll: { sequence: (previous.scroll?.sequence ?? 0) + 1, top },
    selected,
    viewport: { ...next.viewport, top },
  };
};

export const updateMonth = (
  entries: ArchiveState["entries"],
  key: string,
  value: ArchiveState["entries"][string]
) => {
  if (Object.keys(entries).at(-1) === key && entries[key] === value) {
    return entries;
  }
  const recent = Object.entries(entries)
    .filter(([month]) => month !== key)
    .slice(1 - monthCacheLimit);
  return Object.fromEntries([...recent, [key, value]]);
};
