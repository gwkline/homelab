// A table's whole view state as one URL value (DS-21): sort, active
// filters, column order/visibility and row selection, encoded so a page
// can put it in a query parameter and read it back on the next load.
//
// The codec is pure and never touches the router or the location. The
// caller's `key` namespaces the value as well as naming its query
// parameter, so two tables on one page cannot be confused for each
// other. Decode is strict: a value the codec did not write comes back as
// the caller's defaults, never a partial guess, because a URL is user
// input and a table must render something honest when it is wrong.
import { build, encodeList, encodeToken, parse } from "./parse.ts";
import type { DataTableUrlConfig, DataTableUrlState } from "./types.ts";

export type {
  DataTableUrlColumns,
  DataTableUrlConfig,
  DataTableUrlState,
} from "./types.ts";

const VERSION = "v1";
const SEGMENT = ";";

// The state as one query value. Absent fields write no segment at all: a
// table with no sort has no sort key, rather than an empty default the
// decoder would have to tell apart from a real one.
export const encodeDataTableUrl = <K extends string>(
  config: DataTableUrlConfig<K>,
  state: DataTableUrlState<K>
): string => {
  const parts: string[] = [VERSION, `key=${encodeToken(config.key)}`];
  if (state.sort !== undefined) {
    parts.push(`sort=${encodeList([state.sort.column, state.sort.dir])}`);
  }
  for (const filter of state.filters) {
    parts.push(`filter=${encodeList([filter.column, filter.value])}`);
  }
  if (state.columns !== undefined) {
    parts.push(
      `columns=${encodeList(state.columns.order)}`,
      `hidden=${encodeList(state.columns.hidden)}`
    );
  }
  if (state.selection.length > 0) {
    parts.push(`select=${encodeList(state.selection)}`);
  }
  return parts.join(SEGMENT);
};

// Decode the value the caller read from its own query parameter. A
// missing value is the defaults; anything foreign-shaped — another
// table's key, an unknown version, a column this table does not have, a
// broken percent triplet — is the defaults too. The codec never throws.
export const decodeDataTableUrl = <K extends string>(
  config: DataTableUrlConfig<K>,
  value: string | undefined,
  defaults: DataTableUrlState<K>
): DataTableUrlState<K> => {
  if (value === undefined || value === "") {
    return defaults;
  }
  const parsed = parse(value);
  if (parsed === null || parsed.key !== config.key) {
    return defaults;
  }
  return build(config, parsed, defaults) ?? defaults;
};
