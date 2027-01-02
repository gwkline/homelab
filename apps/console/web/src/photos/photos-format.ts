import type { PhotoAsset, PhotosProblem } from "@homelab/api/photos";
import { DateTime, Option } from "effect";

const fullDay = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "full",
  timeZone: "UTC",
});
const shortTime = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

// Capture times are the camera's wall clock written as UTC, so they are
// formatted in UTC to keep their own date.
export const dayLabel = (day: string) =>
  Option.match(DateTime.make(day), {
    onNone: () => "Unknown date",
    onSome: (date) => fullDay.format(DateTime.toEpochMillis(date)),
  });

export const takenLabel = (takenAt: string) =>
  Option.match(DateTime.make(takenAt), {
    onNone: () => takenAt,
    onSome: (date) => shortTime.format(DateTime.toEpochMillis(date)),
  });

export const byDay = (assets: readonly PhotoAsset[]) => {
  const days = new Map<string, { asset: PhotoAsset; index: number }[]>();
  for (const [index, asset] of assets.entries()) {
    const day = asset.takenAt.slice(0, 10);
    const members = days.get(day) ?? [];
    members.push({ asset, index });
    days.set(day, members);
  }
  return [...days];
};

const sizeLabel = (bytes: number) =>
  bytes < 1_000_000
    ? `${Math.round(bytes / 1000)} kB`
    : `${(bytes / 1_000_000).toFixed(1)} MB`;

export const factsOf = (asset: PhotoAsset) =>
  [
    { term: "Taken", value: takenLabel(asset.takenAt) },
    { term: "Place", value: asset.place },
    { term: "Camera", value: asset.camera },
    { term: "Exposure", value: asset.exposure },
    {
      term: "Dimensions",
      value:
        asset.width && asset.height ? `${asset.width} × ${asset.height}` : null,
    },
    {
      term: "Size",
      value: asset.sizeBytes === null ? null : sizeLabel(asset.sizeBytes),
    },
  ].flatMap(({ term, value }) => (value ? [{ term, value }] : []));

export const problemReasons = {
  denied: "This account is not the Photos owner.",
  "not-found": "That album or photo is not in Immich.",
  rejected:
    "Immich refused the Console's API key. Check the key and its permissions.",
  unconfigured: "Immich is not connected to the Console yet.",
  unreachable:
    "Immich could not be reached. Check the Photos app in Apps, then try again.",
} satisfies Record<PhotosProblem["state"], string>;
