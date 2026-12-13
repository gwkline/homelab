// Saved filters are local browser preferences stored through Effect's
// key/value service, independently of route state and cluster data.
import { Effect, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";
import { Command } from "effect/ui";

import {
  MachineSavedFilter,
  decodeSavedFilters,
} from "./saved-filter-decode.ts";
import type { MachineSavedFilter as SavedFilterType } from "./saved-filter-decode.ts";

const KEY = "console.saved-filters.v1";
const SavedFiltersSchema = Schema.Array(MachineSavedFilter);

export const loadMachineSavedFilters: Effect.Effect<
  readonly SavedFilterType[],
  never,
  KeyValueStore.KeyValueStore
> = Effect.gen(function* () {
  const store = yield* KeyValueStore.KeyValueStore;
  const stored = yield* store.get(KEY).pipe(Effect.orElseSucceed(() => null));
  return yield* decodeSavedFilters(stored ?? null);
});

class WriteMachineSavedFilters extends Command.Service<WriteMachineSavedFilters>()(
  "console/WriteMachineSavedFilters",
  {
    args: { filters: SavedFiltersSchema },
    success: Schema.Boolean,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* KeyValueStore.KeyValueStore;
      return ({ filters }: { readonly filters: readonly SavedFilterType[] }) =>
        Effect.match(store.set(KEY, JSON.stringify(filters)), {
          onFailure: () => false,
          onSuccess: () => true,
        });
    })
  );
}

export const WriteMachineSavedFiltersCommand = WriteMachineSavedFilters;
export const SavedFilterLayers = WriteMachineSavedFilters.layer;
