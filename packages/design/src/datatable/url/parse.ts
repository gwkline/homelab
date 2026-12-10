// The private half of the URL codec: the token alphabet, the segment
// parser and the readers that turn parsed words into typed state. Kept
// apart from the public module so each file stays one idea; nothing here
// is exported from the package.
import type { DataTableSort } from "../core/table.ts";
import type { DataTableFilter } from "../filter/index.ts";
import type {
  DataTableUrlColumns,
  DataTableUrlConfig,
  DataTableUrlState,
} from "./types.ts";

const VERSION = "v1";
const SEGMENT = ";";
const LIST = ",";
// The unreserved set an encoder may leave literal; everything else —
// including our own separators and `%` — travels as a percent triplet.
const UNRESERVED = /^[A-Za-z0-9\-_.!~*'()]$/u;
const HEX = /^[0-9A-Fa-f]{2}$/u;
const KNOWN = new Set(["columns", "filter", "hidden", "key", "select", "sort"]);

const TEXT_ENCODER = new TextEncoder();
// Non-fatal: decodeToken proves the bytes were valid UTF-8 by re-encoding
// them, so the decoder can never substitute a replacement character and
// call a malformed value a reading.
const TEXT_DECODER = new TextDecoder();

export const encodeToken = (text: string): string => {
  const bytes = TEXT_ENCODER.encode(text);
  let out = "";
  for (const byte of bytes) {
    const char = String.fromCodePoint(byte);
    out +=
      byte < 0x80 && UNRESERVED.test(char)
        ? char
        : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
};

export const encodeList = (tokens: readonly string[]): string =>
  tokens.map(encodeToken).join(LIST);

// null rather than an exception: the caller treats any unreadable token
// as a foreign value and falls back to its defaults.
const decodeToken = (text: string): string | null => {
  const bytes: number[] = [];
  let index = 0;
  while (index < text.length) {
    const char = text.charAt(index);
    if (char === "%") {
      const hex = text.slice(index + 1, index + 3);
      if (!HEX.test(hex)) {
        return null;
      }
      bytes.push(Number.parseInt(hex, 16));
      index += 3;
    } else if (UNRESERVED.test(char)) {
      bytes.push(char.codePointAt(0) ?? 0);
      index += 1;
    } else {
      return null;
    }
  }
  const decoded = TEXT_DECODER.decode(Uint8Array.from(bytes));
  const roundTrip = TEXT_ENCODER.encode(decoded);
  if (roundTrip.length !== bytes.length) {
    return null;
  }
  for (let byteIndex = 0; byteIndex < roundTrip.length; byteIndex += 1) {
    if (roundTrip[byteIndex] !== bytes[byteIndex]) {
      return null;
    }
  }
  return decoded;
};

// An empty payload is the empty list, the way an all-hidden column set
// still writes `hidden=`; any undecodable token makes the field foreign.
const decodeList = (raw: string): readonly string[] | null => {
  if (raw === "") {
    return [];
  }
  const tokens: string[] = [];
  for (const part of raw.split(LIST)) {
    const token = decodeToken(part);
    if (token === null) {
      return null;
    }
    tokens.push(token);
  }
  return tokens;
};

export interface Parsed {
  readonly columns: readonly string[] | undefined;
  readonly filters: readonly (readonly string[])[] | undefined;
  readonly hidden: readonly string[] | undefined;
  readonly key: string;
  readonly selection: readonly string[] | undefined;
  readonly sort: readonly string[] | undefined;
}

type Fields = Map<string, readonly (readonly string[])[]>;

const single = (fields: Fields, name: string): readonly string[] | undefined =>
  fields.get(name)?.[0];

// Every field but filters is applied at most once; filters repeat in list
// order. A duplicate, a short segment or an unknown name is foreign
// shape, not a value to merge.
export const parse = (value: string): Parsed | null => {
  const segments = value.split(SEGMENT);
  if (segments[0] !== VERSION) {
    return null;
  }
  const fields: Fields = new Map();
  for (const segment of segments.slice(1)) {
    const split = segment.indexOf("=");
    if (split <= 0) {
      return null;
    }
    const name = segment.slice(0, split);
    if (!KNOWN.has(name)) {
      return null;
    }
    const tokens = decodeList(segment.slice(split + 1));
    if (tokens === null) {
      return null;
    }
    const prior = fields.get(name);
    if (prior !== undefined && name !== "filter") {
      return null;
    }
    fields.set(name, prior === undefined ? [tokens] : [...prior, tokens]);
  }
  const key = single(fields, "key");
  const selection = single(fields, "select");
  if (key === undefined || key.length !== 1) {
    return null;
  }
  if (selection !== undefined && selection.length === 0) {
    return null;
  }
  return {
    columns: single(fields, "columns"),
    filters: fields.get("filter"),
    hidden: single(fields, "hidden"),
    key: key[0] ?? "",
    selection,
    sort: single(fields, "sort"),
  };
};

const isColumn = <K extends string>(
  columns: readonly K[],
  token: string
): token is K => columns.some((column) => column === token);

const isDirection = (token: string): token is "asc" | "desc" =>
  token === "asc" || token === "desc";

const readSort = <K extends string>(
  config: DataTableUrlConfig<K>,
  tokens: readonly string[]
): DataTableSort<K> | null => {
  const [column = "", direction = ""] = tokens;
  if (
    tokens.length !== 2 ||
    !isColumn(config.columns, column) ||
    !isDirection(direction)
  ) {
    return null;
  }
  return { column, dir: direction };
};

const readFilters = <K extends string>(
  config: DataTableUrlConfig<K>,
  filters: readonly (readonly string[])[] | undefined,
  fallback: readonly DataTableFilter<K>[]
): readonly DataTableFilter<K>[] | null => {
  if (filters === undefined) {
    return fallback;
  }
  const out: DataTableFilter<K>[] = [];
  for (const tokens of filters) {
    const [column = "", value] = tokens;
    if (
      tokens.length !== 2 ||
      !isColumn(config.columns, column) ||
      value === undefined
    ) {
      return null;
    }
    out.push({ column, value });
  }
  return out;
};

// An order is a permutation of the table's columns: missing or repeated
// keys would leave a column's position undefined, so they are refused
// rather than repaired. Hidden must be a subset of that same vocabulary.
const readColumns = <K extends string>(
  config: DataTableUrlConfig<K>,
  order: readonly string[] | undefined,
  hidden: readonly string[] | undefined,
  fallback: DataTableUrlColumns<K> | undefined
): DataTableUrlColumns<K> | null | undefined => {
  if (order === undefined && hidden === undefined) {
    return fallback;
  }
  if (order === undefined || hidden === undefined) {
    return null;
  }
  if (order.length !== config.columns.length) {
    return null;
  }
  const seen = new Set<string>();
  const ordered: K[] = [];
  for (const token of order) {
    if (!isColumn(config.columns, token) || seen.has(token)) {
      return null;
    }
    seen.add(token);
    ordered.push(token);
  }
  const hiddenSeen = new Set<string>();
  const hiddenKeys: K[] = [];
  for (const token of hidden) {
    if (!isColumn(config.columns, token) || hiddenSeen.has(token)) {
      return null;
    }
    hiddenSeen.add(token);
    hiddenKeys.push(token);
  }
  return { hidden: hiddenKeys, order: ordered };
};

export const build = <K extends string>(
  config: DataTableUrlConfig<K>,
  parsed: Parsed,
  defaults: DataTableUrlState<K>
): DataTableUrlState<K> | null => {
  const sort =
    parsed.sort === undefined ? defaults.sort : readSort(config, parsed.sort);
  if (sort === null) {
    return null;
  }
  const filters = readFilters(config, parsed.filters, defaults.filters);
  if (filters === null) {
    return null;
  }
  const columns = readColumns(
    config,
    parsed.columns,
    parsed.hidden,
    defaults.columns
  );
  if (columns === null) {
    return null;
  }
  const selection =
    parsed.selection === undefined ? defaults.selection : parsed.selection;
  return { columns, filters, selection, sort };
};
