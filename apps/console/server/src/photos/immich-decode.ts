// The Immich v4 responses the proxy reads, and their projection onto the
// Console's own shapes. Everything not named here is dropped.
import type { PhotoAlbum, PhotoAsset } from "@homelab/api/photos";
import { Schema } from "effect";

const text = Schema.optional(Schema.NullOr(Schema.String));
const number = Schema.optional(Schema.NullOr(Schema.Finite));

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

const Asset = Schema.Struct({
  ...OriginalPreviewAsset.fields,
  duration: number,
  exifInfo: Schema.optional(Exif),
  height: number,
  id: Schema.String,
  isFavorite: Schema.Boolean,
  localDateTime: Schema.String,
  originalFileName: Schema.String,
  ownerId: Schema.String,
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
    type: assetType(asset.type),
    width: asset.width ?? null,
  };
};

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
