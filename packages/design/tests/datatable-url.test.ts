// The URL codec's contract (DS-21): every field round-trips exactly, a
// value the codec did not write falls back to the caller's defaults
// instead of a guess, absent fields stay absent instead of empty, and two
// tables on one page keep distinct values through the caller's key.
import { assert, describe, it } from "vitest";

import type {
  DataTableUrlConfig,
  DataTableUrlState,
} from "../src/datatable/url/index.ts";
import {
  decodeDataTableUrl,
  encodeDataTableUrl,
} from "../src/datatable/url/index.ts";

const COLUMNS = ["name", "status", "cpu", "age"] as const;
type Column = (typeof COLUMNS)[number];

const CONFIG: DataTableUrlConfig<Column> = {
  columns: COLUMNS,
  key: "machines",
};

const EMPTY: DataTableUrlState<Column> = {
  columns: undefined,
  filters: [],
  selection: [],
  sort: undefined,
};

const DEFAULTS: DataTableUrlState<Column> = {
  columns: { hidden: ["age"], order: ["cpu", "name", "status", "age"] },
  filters: [{ column: "status", value: "danger" }],
  selection: ["seed"],
  sort: { column: "cpu", dir: "asc" },
};

const roundTrip = (state: DataTableUrlState<Column>) =>
  decodeDataTableUrl(CONFIG, encodeDataTableUrl(CONFIG, state), EMPTY);

describe("the DataTable URL codec's round trip", () => {
  it("carries sort, filters, columns and selection together", () => {
    const state: DataTableUrlState<Column> = {
      columns: { hidden: ["cpu"], order: ["age", "name", "status", "cpu"] },
      filters: [
        { column: "status", value: "ok" },
        { column: "status", value: "warn" },
        { column: "age", value: "3d, ago; 50% = stale" },
      ],
      selection: ["agent-1", "row, 2; third", "ünïcode ✓"],
      sort: { column: "name", dir: "desc" },
    };
    assert.deepEqual(roundTrip(state), state);
  });

  it("carries a sort alone", () => {
    const state: DataTableUrlState<Column> = {
      ...EMPTY,
      sort: { column: "age", dir: "asc" },
    };
    assert.deepEqual(roundTrip(state), state);
  });

  it("carries filters alone, in order", () => {
    const state: DataTableUrlState<Column> = {
      ...EMPTY,
      filters: [
        { column: "name", value: "server" },
        { column: "status", value: "ok" },
      ],
    };
    assert.deepEqual(roundTrip(state), state);
  });

  it("carries column order and an empty hidden set alone", () => {
    const state: DataTableUrlState<Column> = {
      ...EMPTY,
      columns: { hidden: [], order: ["status", "age", "name", "cpu"] },
    };
    assert.deepEqual(roundTrip(state), state);
  });

  it("carries selection alone, in order", () => {
    const state: DataTableUrlState<Column> = {
      ...EMPTY,
      selection: ["build-1", "agent-2"],
    };
    assert.deepEqual(roundTrip(state), state);
  });
});

describe("the DataTable URL codec's absent fields", () => {
  it("writes no state keys for an untouched table", () => {
    const encoded = encodeDataTableUrl(CONFIG, EMPTY);
    assert.notInclude(encoded, "sort=");
    assert.notInclude(encoded, "filter=");
    assert.notInclude(encoded, "columns=");
    assert.notInclude(encoded, "hidden=");
    assert.notInclude(encoded, "select=");
  });

  it("decodes an untranslated table to the caller's defaults", () => {
    assert.strictEqual(
      decodeDataTableUrl(CONFIG, undefined, DEFAULTS),
      DEFAULTS
    );
    assert.strictEqual(decodeDataTableUrl(CONFIG, "", DEFAULTS), DEFAULTS);
  });

  it("decodes its own empty value back to the empty state, not a guess", () => {
    assert.deepEqual(
      decodeDataTableUrl(CONFIG, encodeDataTableUrl(CONFIG, EMPTY), EMPTY),
      EMPTY
    );
  });
});

describe("the DataTable URL codec's namespacing", () => {
  const PODS: DataTableUrlConfig<"name" | "phase"> = {
    columns: ["name", "phase"],
    key: "pods",
  };
  const POD_EMPTY: DataTableUrlState<"name" | "phase"> = {
    columns: undefined,
    filters: [],
    selection: [],
    sort: undefined,
  };

  it("gives two tables on one page distinct values", () => {
    const machines = encodeDataTableUrl(CONFIG, {
      ...EMPTY,
      sort: { column: "name", dir: "asc" },
    });
    const pods = encodeDataTableUrl(PODS, {
      ...POD_EMPTY,
      sort: { column: "phase", dir: "desc" },
    });
    assert.notEqual(machines, pods);
    assert.deepEqual(decodeDataTableUrl(CONFIG, machines, EMPTY), {
      ...EMPTY,
      sort: { column: "name", dir: "asc" },
    });
    assert.deepEqual(decodeDataTableUrl(PODS, pods, POD_EMPTY), {
      ...POD_EMPTY,
      sort: { column: "phase", dir: "desc" },
    });
  });

  it("refuses another table's value as foreign", () => {
    const machines = encodeDataTableUrl(CONFIG, {
      ...EMPTY,
      sort: { column: "name", dir: "asc" },
    });
    assert.strictEqual(
      decodeDataTableUrl(PODS, machines, POD_EMPTY),
      POD_EMPTY
    );
  });
});

describe("the DataTable URL codec's refusals", () => {
  const malformed = [
    "not-a-coded-value",
    "v1",
    "v2;key=machines",
    "v1;key=machines;sort=name",
    "v1;key=machines;sort=colour,asc",
    "v1;key=machines;sort=name,sideways",
    "v1;key=machines;filter=status",
    "v1;key=machines;filter=colour,ok",
    "v1;key=machines;columns=name,status",
    "v1;key=machines;columns=name,status,cpu,age,age",
    "v1;key=machines;columns=name,status,cpu,age;hidden=cpu,cpu",
    "v1;key=machines;hidden=cpu",
    "v1;key=machines;columns=name,status,cpu,age;hidden=nope",
    "v1;key=machines;sort=name,asc;sort=cpu,desc",
    "v1;key=machines;select=",
    "v1;key=machines;bogus=x",
    "v1;key=machines;filter=status,%ZZ",
    "v1;key=machines;sort=name,asc;garbage",
    "v1;key=machines;filter=status,%FF",
  ];

  for (const value of malformed) {
    it(`returns the caller's defaults for ${JSON.stringify(value)}`, () => {
      assert.strictEqual(decodeDataTableUrl(CONFIG, value, DEFAULTS), DEFAULTS);
    });
  }
});
