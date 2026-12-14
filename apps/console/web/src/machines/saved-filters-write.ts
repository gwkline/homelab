import { Effect, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";
import { Command } from "effect/ui";

import { MachineSavedFilter } from "./saved-filter-decode.ts";
import type { MachineSavedFilter as SavedFilterType } from "./saved-filter-decode.ts";

const KEY = "console.saved-filters.v1";
const SavedFiltersSchema = Schema.Array(MachineSavedFilter);
const StoredSavedViewsJson = Schema.fromJsonString(
  Schema.Array(Schema.Unknown)
);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

class WriteMachineSavedFilters extends Command.Service<WriteMachineSavedFilters>()(
  "console/WriteMachineSavedFilters",
  { args: { filters: SavedFiltersSchema }, success: Schema.Boolean }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* KeyValueStore.KeyValueStore;
      return ({ filters }: { readonly filters: readonly SavedFilterType[] }) =>
        Effect.gen(function* () {
          const raw = yield* store
            .get(KEY)
            .pipe(Effect.orElseSucceed(() => null));
          const existing =
            raw === null || raw === undefined
              ? []
              : yield* Schema.decodeEffect(StoredSavedViewsJson)(raw).pipe(
                  Effect.orElseSucceed(() => [])
                );
          // Machine saves preserve opaque non-machine entries. Collection
          // pages decode and validate their own records when their lazy UI loads.
          const otherViews = existing.filter(
            (view) => !isRecord(view) || view.scope !== "machines"
          );
          const encoded = yield* Schema.encodeEffect(StoredSavedViewsJson)([
            ...otherViews,
            ...filters,
          ]).pipe(Effect.orElseSucceed(() => "[]"));
          return yield* Effect.match(store.set(KEY, encoded), {
            onFailure: () => false,
            onSuccess: () => true,
          });
        });
    })
  );
}

export const WriteMachineSavedFiltersCommand = WriteMachineSavedFilters;
export const SavedFilterLayers = WriteMachineSavedFilters.layer;
