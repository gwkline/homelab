// The URL codec's public shapes (DS-21): the page owns the state, the
// codec carries it to and from the query string. Nothing here renders or
// navigates; the types are the contract the page builds against.
import type { DataTableSort } from "../core/table.ts";
import type { DataTableFilter } from "../filter/index.ts";

// The column state a table persists: the full order the user arranged,
// and which of those keys are hidden. Order covers every column so the
// state survives a column set that later grows; hidden is the subset not
// shown. Keeping the key column visible is the column control's rule,
// not the codec's.
export interface DataTableUrlColumns<K extends string> {
  readonly hidden: readonly K[];
  readonly order: readonly K[];
}

// Sort and columns are absent until the user changes them; filters and
// selection are lists, empty when nothing is active.
export interface DataTableUrlState<K extends string> {
  readonly columns: DataTableUrlColumns<K> | undefined;
  readonly filters: readonly DataTableFilter<K>[];
  readonly selection: readonly string[];
  readonly sort: DataTableSort<K> | undefined;
}

// `key` is both the value's namespace and the caller's query-parameter
// name. `columns` is the table's vocabulary: decode refuses a sort,
// filter or order naming a column it does not know, so a stale or
// hand-written URL cannot smuggle a foreign field into the table.
export interface DataTableUrlConfig<K extends string> {
  readonly columns: readonly K[];
  readonly key: string;
}
