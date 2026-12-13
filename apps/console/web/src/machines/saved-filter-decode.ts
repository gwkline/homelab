// Storage is untrusted browser input. Parse and schema-decode it at this
// boundary, discarding malformed entries before the page sees them.
import { Effect, Schema } from "effect";

const MachineFilterQuery = Schema.Struct({
  capacity: Schema.optional(Schema.Literals(["cpu", "memory", "disk"])),
  filter: Schema.optional(Schema.String),
  readiness: Schema.optional(Schema.Literals(["ready", "not-ready"])),
  role: Schema.optional(Schema.String),
  unhealthy: Schema.optional(Schema.Literals(["true"])),
});

export const MachineSavedFilter = Schema.Struct({
  name: Schema.String,
  query: MachineFilterQuery,
  scope: Schema.Literals(["machines"]),
});

export type MachineSavedFilter = typeof MachineSavedFilter.Type;

const SavedFiltersSchema = Schema.Array(MachineSavedFilter);

const clean = (
  filters: readonly MachineSavedFilter[]
): readonly MachineSavedFilter[] => {
  const seen = new Set<string>();
  return filters.filter((filter) => {
    const normalized = filter.name.trim().toLowerCase();
    if (normalized === "" || seen.has(normalized)) {
      return false;
    }
    seen.add(normalized);
    return filter.scope === "machines";
  });
};

export const decodeSavedFilters = (
  value: string | null
): Effect.Effect<readonly MachineSavedFilter[]> =>
  value === null
    ? Effect.succeed([])
    : Schema.decodeEffect(Schema.fromJsonString(SavedFiltersSchema))(
        value
      ).pipe(
        Effect.map(clean),
        Effect.orElseSucceed(() => [])
      );
