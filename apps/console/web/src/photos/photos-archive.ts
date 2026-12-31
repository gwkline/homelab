import { BucketAsset } from "@homelab/api/photos";
import type { TimeBucket } from "@homelab/api/photos";
import { Schema } from "effect";

import {
  estimateBucketHeight,
  groupBucketsByYear,
  inWindow,
  rowGap,
  ZoomLevel,
} from "./photos-layout.ts";
import { rowsFor } from "./photos-month-rows.ts";
import type { MonthRows, Row } from "./photos-month-rows.ts";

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
  atEnd: Schema.Boolean,
  entries: Schema.Record(Schema.String, BucketState),
  focalMonth: Schema.NullOr(Schema.String),
  focalShift: Schema.NullOr(
    Schema.Struct({ id: Schema.String, x: Schema.Finite })
  ),
  loadingMonths: Schema.Record(Schema.String, Schema.Finite),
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
  x: Schema.optional(Schema.Finite),
  y: Schema.Finite,
});
export type ArchiveFocus = typeof ArchiveFocus.Type;

export const initialArchive = (
  scope: string,
  zoom: ZoomLevel
): ArchiveState => ({
  atEnd: false,
  entries: {},
  focalMonth: null,
  focalShift: null,
  loadingMonths: {},
  scope,
  scroll: null,
  selected: null,
  viewerStep: null,
  viewport: { height: 720, top: 0, width: 320 },
  zoom,
});

const monthCacheLimit = 150;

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

const blockAt = (blocks: readonly ArchiveBlock[], top: number) =>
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
  const next = {
    ...state,
    atEnd: !moved && state.atEnd,
    focalShift: moved ? null : state.focalShift,
    selected: moved ? null : state.selected,
    viewport,
  };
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

const photoX = (row: Row | undefined, id: string, fraction: number) => {
  const pack = row?.row;
  const index = pack?.items.findIndex((item) => item.id === id) ?? -1;
  if (!pack || index < 0) {
    return null;
  }
  const left = pack.widths
    .slice(0, index)
    .reduce((sum, width) => sum + width + rowGap, 0);
  return left + (pack.widths[index] ?? 0) * fraction;
};

const alignPhoto = (target: ArchiveBlock, focus: ArchiveFocus) => {
  if (focus.id === null || focus.x === undefined) {
    return null;
  }
  const x = photoX(target.month?.photos.get(focus.id), focus.id, 0.5);
  return x === null ? null : { id: focus.id, x: focus.x - x };
};

const selectedMonth = (
  previous: ArchiveState,
  next: ArchiveState,
  origin: ArchiveBlock | undefined,
  focus: ArchiveFocus
) => {
  if (previous.zoom === next.zoom) {
    return next.selected;
  }
  if (focus.id !== null) {
    return null;
  }
  const remembered = previous.focalMonth;
  const year = previous.selected ?? origin?.key;
  return previous.zoom === "years" && year && remembered?.startsWith(year)
    ? remembered
    : previous.selected;
};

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
  const changed = previous.zoom !== next.zoom;
  const overview = next.zoom === "years" || next.zoom === "months";
  const requested = jump ?? selectedMonth(previous, next, origin, focus);
  const key = requested ?? origin?.key ?? "";
  const target = after.blocks.find(
    (block) => block.key.startsWith(key) || key.startsWith(block.key)
  );
  if (!target) {
    return next;
  }
  const atEnd = !changed && next.atEnd;
  const selected = requested || (changed && overview) ? target.key : null;
  const focalMonth = key.length === 4 ? previous.focalMonth : key;
  const focalShift = changed ? alignPhoto(target, focus) : next.focalShift;
  const entries = jump || changed ? touchMonth(next, target.key) : next.entries;
  return scrollToTarget(
    { ...next, atEnd, entries, focalMonth, focalShift, selected },
    target,
    after.height,
    previous.viewport.top,
    origin,
    { ...focus, y: focusY }
  );
};

const scrollToTarget = (
  next: ArchiveState,
  target: ArchiveBlock,
  height: number,
  previousTop: number,
  origin: ArchiveBlock | undefined,
  focus: ArchiveFocus
): ArchiveState => {
  const offset =
    origin && !next.selected
      ? anchorOffset(origin, target, focus, previousTop + focus.y - origin.top)
      : 0;
  const anchored = next.selected ? target.top : target.top + offset - focus.y;
  const desired = next.atEnd ? height : anchored;
  const top = Math.max(0, Math.min(height - next.viewport.height, desired));
  if (top === next.viewport.top) {
    return next;
  }
  return {
    ...next,
    scroll: { sequence: (next.scroll?.sequence ?? 0) + 1, top },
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
