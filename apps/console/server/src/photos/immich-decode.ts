// The Immich v4 responses the proxy reads, and their projection onto the
// Console's own shapes. Everything not named here is dropped.
import { Buffer } from "node:buffer";

import type { BucketAsset, PhotoAlbum, PhotoAsset } from "@homelab/api/photos";
import { DateTime, Effect, Option, Schema } from "effect";

import { ImmichFailure } from "./immich-failure.ts";

const text = Schema.optional(Schema.NullOr(Schema.String));
const number = Schema.optional(Schema.NullOr(Schema.Finite));

export const MonthBucket = Schema.String.check(
  Schema.isPattern(/^(?!0000)\d{4}-(?:0[1-9]|1[0-2])-01$/u)
);
export const isDisplayMonth = Schema.is(MonthBucket);

const Exif = Schema.Struct({
  city: text,
  country: text,
  description: text,
  exposureTime: text,
  fNumber: number,
  fileSizeInByte: number,
  iso: number,
  make: text,
  model: text,
});

export const OriginalPreviewAsset = Schema.Struct({
  isEdited: Schema.optional(Schema.Boolean),
  originalMimeType: text,
  type: Schema.String,
});

export const browserImage = (type: string) =>
  /^(?:image\/(?:jpeg|png|webp|gif|avif))$/u.test(type);

export const canPreviewOriginal = (asset: typeof OriginalPreviewAsset.Type) =>
  asset.type === "IMAGE" &&
  asset.isEdited === false &&
  browserImage(asset.originalMimeType ?? "");

export const Asset = Schema.Struct({
  ...OriginalPreviewAsset.fields,
  duration: number,
  exifInfo: Schema.optional(Exif),
  height: number,
  id: Schema.String,
  isFavorite: Schema.Boolean,
  localDateTime: Schema.String,
  originalFileName: Schema.String,
  ownerId: Schema.String,
  thumbhash: Schema.optionalKey(Schema.Unknown),
  width: number,
});

// The account behind the API key.
export const Me = Schema.Struct({ id: Schema.String });

export const SearchResponse = Schema.Struct({
  assets: Schema.Struct({
    items: Schema.Array(Asset),
    nextCursor: Schema.NullOr(Schema.String),
  }),
});

export const ImmichTimeBucket = Schema.Struct({
  count: Schema.Natural,
  timeBucket: Schema.String.check(
    Schema.isPattern(/^(?:\d{4}|[1-9]\d{4,}|[+-]\d{6})-(?:0[1-9]|1[0-2])-01$/u)
  ),
});

export const ImmichTimeBucketAssets = Schema.Struct({
  city: Schema.optional(Schema.Array(Schema.NullOr(Schema.String))),
  country: Schema.optional(Schema.Array(Schema.NullOr(Schema.String))),
  duration: Schema.Array(Schema.NullOr(Schema.Finite)),
  fileCreatedAt: Schema.Array(Schema.String),
  id: Schema.Array(Schema.String.check(Schema.isUUID())),
  isFavorite: Schema.Array(Schema.Boolean),
  isImage: Schema.Array(Schema.Boolean),
  localOffsetHours: Schema.Array(Schema.Finite),
  ownerId: Schema.Array(Schema.String),
  ratio: Schema.Array(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))),
  thumbhash: Schema.Array(Schema.Unknown),
});

export const Album = Schema.Struct({
  albumName: Schema.String,
  albumThumbnailAssetId: Schema.NullOr(Schema.String),
  assetCount: Schema.Finite,
  description: text,
  endDate: text,
  id: Schema.String,
  startDate: text,
});

const joined = (parts: (string | null | undefined)[], separator: string) =>
  parts.filter(Boolean).join(separator) || null;

const photoThumbhash = (value: unknown) => {
  if (typeof value !== "string" || value.length < 4 || value.length > 128) {
    return null;
  }
  const canonical = Buffer.from(value, "base64").toString("base64");
  return value === canonical || value === canonical.replace(/[=]+$/u, "")
    ? value
    : null;
};

const assetType = (type: string) => {
  if (type === "IMAGE") {
    return "image" as const;
  }
  return type === "VIDEO" ? ("video" as const) : ("other" as const);
};

export const photoAsset = (
  asset: typeof Asset.Type,
  me: typeof Me.Type | null
): PhotoAsset => {
  const exif = asset.exifInfo;
  return {
    camera: joined([exif?.make, exif?.model], " "),
    canPreviewOriginal: canPreviewOriginal(asset),
    description: exif?.description || null,
    durationMs: asset.duration ?? null,
    exposure: joined(
      [
        exif?.fNumber ? `f/${exif.fNumber}` : null,
        exif?.exposureTime ? `${exif.exposureTime} s` : null,
        exif?.iso ? `ISO ${exif.iso}` : null,
      ],
      " · "
    ),
    favorite: asset.isFavorite,
    height: asset.height ?? null,
    id: asset.id,
    isEdited: asset.isEdited ?? true,
    name: asset.originalFileName,
    owned: me === null || asset.ownerId === me.id,
    place: joined([exif?.city, exif?.country], ", "),
    sizeBytes: exif?.fileSizeInByte ?? null,
    takenAt: asset.localDateTime,
    thumbhash: photoThumbhash(asset.thumbhash),
    type: assetType(asset.type),
    width: asset.width ?? null,
  };
};

const malformedBucket = () => new ImmichFailure({ state: "unreachable" });

const assetTimestamp =
  /^(?<date>\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?<zone>Z|[+-]\d{2}:\d{2})?$/u;

const parseAssetTimestamp = (utc: string) => {
  const { date, zone } = assetTimestamp.exec(utc)?.groups ?? {};
  if (
    !date ||
    !Option.exists(DateTime.make(date), (day) =>
      DateTime.formatIso(day).startsWith(date)
    )
  ) {
    return Option.none();
  }
  return DateTime.make(zone ? utc : `${utc}Z`);
};

const offsetLimit = 14;
const minimumPhotoRatio = 0.05;
const maximumPhotoRatio = 20;

const localTime = (utc: string, offsetHours: number) =>
  parseAssetTimestamp(utc).pipe(
    Option.flatMap((time) =>
      DateTime.make(
        DateTime.toEpochMillis(time) +
          Math.round(
            Math.max(-offsetLimit, Math.min(offsetLimit, offsetHours)) *
              3_600_000
          )
      )
    ),
    Option.map((time) => DateTime.formatIso(time).slice(0, 19)),
    Option.getOrNull
  );

export const photoBucketAssets = Effect.fnUntraced(function* (
  columnar: typeof ImmichTimeBucketAssets.Type,
  me: typeof Me.Type | null
) {
  if (
    new Set(columnar.id.map((id) => id.toLowerCase())).size !==
      columnar.id.length ||
    Object.values(columnar).some(
      (column) => column && column.length !== columnar.id.length
    )
  ) {
    return yield* malformedBucket();
  }
  const assets: BucketAsset[] = [];
  for (const [index, id] of columnar.id.entries()) {
    const durationMs = columnar.duration[index];
    const favorite = columnar.isFavorite[index];
    const fileCreatedAt = columnar.fileCreatedAt[index];
    const isImage = columnar.isImage[index];
    const offset = columnar.localOffsetHours[index];
    const ownerId = columnar.ownerId[index];
    const ratio = columnar.ratio[index];
    const thumbhash = columnar.thumbhash[index];
    if (
      durationMs === undefined ||
      favorite === undefined ||
      fileCreatedAt === undefined ||
      isImage === undefined ||
      offset === undefined ||
      ownerId === undefined ||
      ratio === undefined
    ) {
      return yield* malformedBucket();
    }
    const takenAt = localTime(fileCreatedAt, offset);
    if (takenAt === null) {
      return yield* malformedBucket();
    }
    assets.push({
      durationMs,
      favorite,
      id,
      owned: me === null || ownerId === me.id,
      place: joined([columnar.city?.[index], columnar.country?.[index]], ", "),
      ratio:
        ratio === 0
          ? 0.25
          : Math.max(minimumPhotoRatio, Math.min(maximumPhotoRatio, ratio)),
      takenAt,
      thumbhash: photoThumbhash(thumbhash),
      type: isImage ? "image" : "video",
    });
  }
  return assets;
});

export const photoAlbum = (album: typeof Album.Type): PhotoAlbum => ({
  count: album.assetCount,
  coverId: album.albumThumbnailAssetId,
  description: album.description ?? "",
  endDate: album.endDate ?? null,
  id: album.id,
  name: album.albumName,
  startDate: album.startDate ?? null,
});

// The request bodies the fixture Immich answers.
export const decodeFixtureBody = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      cursor: Schema.optional(Schema.String),
      filter: Schema.optional(
        Schema.Struct({
          albumIds: Schema.optional(
            Schema.Struct({ any: Schema.Array(Schema.String) })
          ),
          isFavorite: Schema.optional(Schema.Struct({ eq: Schema.Boolean })),
          originalFileName: Schema.optional(
            Schema.Struct({ like: Schema.String })
          ),
        })
      ),
      isFavorite: Schema.optional(Schema.Boolean),
      size: Schema.optional(Schema.Finite),
    })
  )
);
