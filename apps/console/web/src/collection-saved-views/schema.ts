import { Option, Schema } from "effect";

import { MachineSavedFilter } from "../machines/saved-filter-decode.ts";

const COLLECTION_SCOPES = [
  "events",
  "issues",
  "jobs",
  "namespaces",
  "pods",
  "services",
  "storage",
  "workloads",
] as const;

export const CollectionScope = Schema.Literals([
  "machines",
  ...COLLECTION_SCOPES,
]);
export type CollectionScope = typeof CollectionScope.Type;
export const CollectionPageScope = Schema.Literals(COLLECTION_SCOPES);
export type CollectionPageScope = typeof CollectionPageScope.Type;

export const CollectionSavedView = Schema.Struct({
  name: Schema.String,
  query: Schema.Record(Schema.String, Schema.String),
  scope: CollectionPageScope,
});
export type CollectionSavedView = typeof CollectionSavedView.Type;

export const StoredSavedView = Schema.Union([
  MachineSavedFilter,
  CollectionSavedView,
]);
export type StoredSavedView = typeof StoredSavedView.Type;

export const decodeSavedViewsJson = (
  raw: string | null
): readonly StoredSavedView[] => {
  if (raw === null) {
    return [];
  }
  return Option.getOrElse(
    Schema.decodeUnknownOption(
      Schema.fromJsonString(Schema.Array(StoredSavedView))
    )(raw),
    () => []
  );
};

export const SavedViewMessages = {
  OpenSavedView: {},
  PickedSavedView: { value: Schema.String },
  RemoveSavedView: {},
  RenameSavedView: {},
  SaveCurrentSavedView: {},
  SavedViewsStoreFailed: {},
  SavedViewsStored: {
    feedback: Schema.String,
    savedViews: Schema.Array(CollectionSavedView),
    scope: CollectionPageScope,
    selectedView: Schema.String,
  },
  UpdatedSavedViewName: { value: Schema.String },
};

export const scopedViews = (
  views: readonly StoredSavedView[],
  scope: CollectionScope
): readonly CollectionSavedView[] =>
  views.filter((view): view is CollectionSavedView => view.scope === scope);

export const cleanSavedViews = (
  views: readonly StoredSavedView[]
): readonly StoredSavedView[] => {
  const seen = new Set<string>();
  return views.filter((view) => {
    const key = `${view.scope}:${view.name.trim().toLocaleLowerCase()}`;
    if (view.name.trim() === "" || seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
};
