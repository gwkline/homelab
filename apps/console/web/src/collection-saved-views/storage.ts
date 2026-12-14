import { Effect, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";
import { Command } from "effect/ui";

import {
  cleanSavedViews,
  CollectionSavedView,
  StoredSavedView,
} from "./schema.ts";
import type {
  CollectionPageScope,
  CollectionSavedView as SavedView,
} from "./schema.ts";

const KEY = "console.saved-filters.v1";
const AllSavedViewsSchema = Schema.Array(StoredSavedView);
const readAll = (raw: string | null) =>
  raw === null
    ? Effect.succeed<readonly StoredSavedView[]>([])
    : Schema.decodeEffect(Schema.fromJsonString(AllSavedViewsSchema))(raw).pipe(
        Effect.map(cleanSavedViews),
        Effect.orElseSucceed(() => [] as const)
      );

const SavedViewsSchema = Schema.Array(CollectionSavedView);
const StoredSavedViewsJson = Schema.fromJsonString(AllSavedViewsSchema);
class WriteCollectionSavedViews extends Command.Service<WriteCollectionSavedViews>()(
  "console/WriteCollectionSavedViews",
  {
    args: {
      scope: Schema.Literals([
        "events",
        "issues",
        "namespaces",
        "pods",
        "services",
        "storage",
        "workloads",
      ]),
      views: SavedViewsSchema,
    },
    success: Schema.Boolean,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* KeyValueStore.KeyValueStore;
      return ({
        scope,
        views,
      }: {
        readonly scope: CollectionPageScope;
        readonly views: readonly SavedView[];
      }) =>
        Effect.gen(function* () {
          const raw = yield* store
            .get(KEY)
            .pipe(Effect.orElseSucceed(() => null));
          const existing = yield* readAll(raw ?? null);
          const next = [
            ...existing.filter((view) => view.scope !== scope),
            ...views,
          ];
          const encoded = yield* Schema.encodeEffect(StoredSavedViewsJson)(
            next
          ).pipe(Effect.orElseSucceed(() => "[]"));
          return yield* Effect.match(store.set(KEY, encoded), {
            onFailure: () => false,
            onSuccess: () => true,
          });
        });
    })
  );
}

export const WriteCollectionSavedViewsCommand = WriteCollectionSavedViews;
export const CollectionSavedViewsLayer = WriteCollectionSavedViews.layer;
