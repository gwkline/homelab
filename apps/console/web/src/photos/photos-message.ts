import { PhotoAsset } from "@homelab/api/photos";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";

export const Message = UiSchema.TaggedEnum({
  AccessDenied: {},
  ClosedViewer: {},
  FailedFavorite: {},
  LoadedMore: {},
  OpenedPhoto: { asset: PhotoAsset, index: Schema.Finite },
  SavedFavorite: { favorite: Schema.Boolean, id: Schema.String },
  Stepped: { delta: Schema.Literals([-1, 1]) },
  ToggledFavorite: {},
  ToggledFavorites: {},
  UpdatedSearch: { value: Schema.String },
});
