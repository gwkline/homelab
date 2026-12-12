// The DataTable's old import path, kept as the package's public entry:
// the implementation lives in datatable/core/** since DS-18 absorbed
// it, and every existing importer keeps compiling through these named
// re-exports (no barrel: one module, one explicit list).
export type {
  DataTableColumn,
  DataTableDensity,
  DataTableRowEntry,
  DataTableSort,
} from "./datatable/core/table.ts";
export { DataTable, Num } from "./datatable/core/table.ts";
