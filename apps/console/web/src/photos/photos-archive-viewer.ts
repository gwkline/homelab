import type {
  BucketAsset,
  PhotoAsset,
  PhotosProblem,
  TimeBucket,
} from "@homelab/api/photos";
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";

import { reposition, updateMonth } from "./photos-archive.ts";
import type { ArchiveState } from "./photos-archive.ts";
import type { Selected } from "./photos-component.ts";
import { takenLabel } from "./photos-format.ts";

export const loadedAssets = (
  result: AsyncResult.AsyncResult<
    { readonly items: readonly PhotoAsset[] },
    PhotosProblem
  >
) => Option.getOrUndefined(AsyncResult.value(result))?.items ?? [];

export const neighbors = (
  items: readonly PhotoAsset[],
  viewer: typeof Selected.Type
) => {
  const found = items.findIndex((item) => item.id === viewer.asset.id);
  const at = found === -1 ? viewer.index : found;
  return { next: found === -1 ? at : at + 1, previous: at - 1 };
};

export const fromBucket = (
  asset: BucketAsset,
  index: number,
  bucket: string
): typeof Selected.Type => ({
  asset: {
    ...asset,
    camera: null,
    description: null,
    exposure: null,
    height: null,
    name: `${asset.type === "video" ? "Video" : "Photo"} · ${takenLabel(asset.takenAt)}`,
    sizeBytes: null,
    width: null,
  },
  bucket,
  index,
});

type Buckets = readonly (typeof TimeBucket.Type)[];
type Delta = -1 | 1;
type Destination = typeof Selected.Type | string | null;

const acrossMonths = (
  entries: ArchiveState["entries"],
  buckets: Buckets,
  month: string,
  delta: Delta
): Destination => {
  const at = buckets.findIndex(({ timeBucket }) => timeBucket === month);
  if (at === -1) {
    return null;
  }
  for (
    let index = at + delta;
    index >= 0 && index < buckets.length;
    index += delta
  ) {
    const bucket = buckets[index];
    if (!bucket) {
      break;
    }
    const { count, timeBucket } = bucket;
    const items = entries[timeBucket]?.items;
    if (!items && count > 0) {
      return timeBucket;
    }
    const edge = delta === 1 ? 0 : (items?.length ?? 0) - 1;
    const asset = items?.[edge];
    if (asset) {
      return fromBucket(asset, edge, timeBucket);
    }
  }
  return null;
};

export const adjacentPhotos = (
  entries: ArchiveState["entries"],
  buckets: Buckets,
  viewer: typeof Selected.Type
) => {
  const month = viewer.bucket ?? "";
  const items = entries[month]?.items ?? [];
  const at = items.findIndex((item) => item.id === viewer.asset.id);
  const neighbor = (delta: Delta) => {
    const index =
      at === -1 ? viewer.index + (delta === -1 ? -1 : 0) : at + delta;
    const asset = items[index];
    return asset
      ? fromBucket(asset, index, month)
      : acrossMonths(entries, buckets, month, delta);
  };
  return { next: neighbor(1), previous: neighbor(-1) };
};

const follow = (
  archive: ArchiveState,
  viewer: typeof Selected.Type,
  destination: Destination,
  delta: Delta
) =>
  typeof destination === "string"
    ? {
        archive: { ...archive, viewerStep: { delta, key: destination } },
        viewer,
      }
    : {
        archive: { ...archive, viewerStep: null },
        viewer: destination ?? viewer,
      };

export const stepArchive = (
  archive: ArchiveState,
  buckets: Buckets,
  viewer: typeof Selected.Type,
  delta: Delta
) => {
  const { next, previous } = adjacentPhotos(archive.entries, buckets, viewer);
  const destination = delta === 1 ? next : previous;
  const entry =
    typeof destination === "string" ? archive.entries[destination] : undefined;
  const state =
    typeof destination === "string" && entry?.unavailable
      ? {
          ...archive,
          entries: updateMonth(archive.entries, destination, {
            ...entry,
            retry: entry.retry + 1,
            unavailable: false,
          }),
        }
      : archive;
  return follow(state, viewer, destination, delta);
};

const finishArchiveStep = (
  archive: ArchiveState,
  buckets: Buckets,
  viewer: typeof Selected.Type | null,
  key: string
) => {
  const step = archive.viewerStep;
  const items = archive.entries[key]?.items;
  if (viewer === null || step?.key !== key || !items) {
    return { archive, viewer };
  }
  const edge = step.delta === 1 ? 0 : items.length - 1;
  const asset = items[edge];
  const destination = asset
    ? fromBucket(asset, edge, key)
    : acrossMonths(archive.entries, buckets, key, step.delta);
  return follow(archive, viewer, destination, step.delta);
};

export const receiveArchiveMonth = (
  archive: ArchiveState,
  buckets: Buckets,
  viewer: typeof Selected.Type | null,
  {
    items,
    retry,
    scope,
    timeBucket,
  }: {
    readonly items: readonly BucketAsset[] | null;
    readonly retry: number;
    readonly scope: string;
    readonly timeBucket: string;
  }
) => {
  if (archive.scope !== scope || archive.loadingMonths[timeBucket] !== retry) {
    return { archive, viewer };
  }
  const { [timeBucket]: _finished, ...loadingMonths } = archive.loadingMonths;
  const entries = updateMonth(archive.entries, timeBucket, {
    items,
    retry,
    unavailable: items === null,
  });
  const updated = reposition(
    buckets,
    archive,
    { ...archive, entries, loadingMonths },
    { id: null, y: 0 },
    null
  );
  return finishArchiveStep(updated, buckets, viewer, timeBucket);
};

export const beginArchiveMonth = (
  archive: ArchiveState,
  {
    retry,
    scope,
    timeBucket,
  }: { retry: number; scope: string; timeBucket: string }
) => {
  const entry = archive.entries[timeBucket];
  if (
    archive.scope !== scope ||
    (entry?.retry ?? 0) !== retry ||
    entry?.items ||
    archive.loadingMonths[timeBucket] !== undefined ||
    entry?.unavailable
  ) {
    return null;
  }
  return {
    ...archive,
    loadingMonths: { ...archive.loadingMonths, [timeBucket]: retry },
  };
};

export const withFavorite = (
  archive: ArchiveState,
  onlyFavorites: boolean,
  { favorite, id }: Pick<PhotoAsset, "favorite" | "id">
): ArchiveState => {
  const entries = { ...archive.entries };
  for (const [key, entry] of Object.entries(entries)) {
    if (!entry.items?.some((item) => item.id === id)) {
      continue;
    }
    entries[key] = {
      ...entry,
      items:
        onlyFavorites && !favorite
          ? entry.items.filter((item) => item.id !== id)
          : entry.items.map((item) =>
              item.id === id ? { ...item, favorite } : item
            ),
    };
  }
  return { ...archive, entries };
};
