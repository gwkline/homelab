import type {
  BucketAsset,
  PhotoAsset,
  PhotosProblem,
  TimeBucket,
} from "@homelab/api/photos";
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";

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

export const adjacentPhotos = (
  entries: ArchiveState["entries"],
  buckets: readonly (typeof TimeBucket.Type)[],
  viewer: typeof Selected.Type
) => {
  const month = viewer.bucket ?? "";
  const items = entries[month]?.items ?? [];
  const at = items.findIndex((item) => item.id === viewer.asset.id);
  const bucketIndex = buckets.findIndex(
    ({ timeBucket }) => timeBucket === month
  );
  const neighbor = (delta: -1 | 1) => {
    const index =
      at === -1 ? viewer.index + (delta === -1 ? -1 : 0) : at + delta;
    const asset = items[index];
    if (asset) {
      return fromBucket(asset, index, month);
    }
    const key =
      bucketIndex === -1 ? undefined : buckets[bucketIndex + delta]?.timeBucket;
    const adjacent = key ? entries[key]?.items : null;
    const edge = delta === 1 ? 0 : (adjacent?.length ?? 0) - 1;
    const edgeAsset = adjacent?.[edge];
    return key && edgeAsset ? fromBucket(edgeAsset, edge, key) : null;
  };
  return { next: neighbor(1), previous: neighbor(-1) };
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
