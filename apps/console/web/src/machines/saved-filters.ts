// Saved filters are local browser preferences stored through Effect's
// key/value service, independently of route state and cluster data.
import { Effect } from "effect";
import { KeyValueStore } from "effect/persistence";

import { decodeSavedFilters } from "./saved-filter-decode.ts";
import type { MachineSavedFilter } from "./saved-filter-decode.ts";

const KEY = "console.saved-filters.v1";

export const loadMachineSavedFilters: Effect.Effect<
  readonly MachineSavedFilter[],
  never,
  KeyValueStore.KeyValueStore
> = Effect.gen(function* () {
  const store = yield* KeyValueStore.KeyValueStore;
  const stored = yield* store.get(KEY).pipe(Effect.orElseSucceed(() => null));
  return yield* decodeSavedFilters(stored ?? null);
});
