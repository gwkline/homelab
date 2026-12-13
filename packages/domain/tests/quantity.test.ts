import { it } from "@effect/vitest";
import { Result, Schema } from "effect";
import { assert } from "vitest";

import {
  parseCpuQuantity,
  parseMemoryQuantity,
  Quantity,
  quantityToNumber,
} from "../src/quantity.ts";

const decode = Schema.decodeUnknownResult(Quantity);
const encode = Schema.encodeSync(Quantity);

// Every spelling the grammar admits, built from its parts rather than
// sampled: all signs, a spread of decimal literals, and every suffix family
// including exponent markers and signs. A property test over this product
// fails if any one production is dropped from the schema.
const signs = ["", "+", "-"];
const values = [
  "0",
  "1",
  "4",
  "250",
  "1.5",
  ".5",
  "1.",
  "007",
  "16312384",
  "3.14159",
];
const suffixes = [
  "",
  "n",
  "u",
  "m",
  "k",
  "M",
  "G",
  "T",
  "P",
  "E",
  "Ki",
  "Mi",
  "Gi",
  "Ti",
  "Pi",
  "Ei",
  "e0",
  "e3",
  "E-2",
  "e+6",
];
const quantities = signs.flatMap((sign) =>
  values.flatMap((value) =>
    suffixes.map((suffix) => `${sign}${value}${suffix}`)
  )
);

it("decodes the quantity spellings the cluster reports", () => {
  const readings = [
    ["4", 4],
    ["250m", 0.25],
    ["1m", 0.001],
    ["1n", 1e-9],
    ["1u", 1e-6],
    ["1k", 1000],
    ["2G", 2_000_000_000],
    ["1Ki", 1024],
    ["1Mi", 1_048_576],
    ["16312384Ki", 16_703_881_216],
    ["1.5Gi", 1_610_612_736],
    ["1Ei", 1_152_921_504_606_846_976],
    ["1e3", 1000],
    ["1E3", 1000],
    ["1e-3", 0.001],
    ["-2Gi", -2_147_483_648],
  ] as const;
  for (const [text, expected] of readings) {
    const parts = Result.getOrThrow(decode(text));
    assert.strictEqual(quantityToNumber(parts), expected, text);
  }
});

it("every enumerated suffix scales by its own factor", () => {
  const factors = [
    ["", 1],
    ["n", 1e-9],
    ["u", 1e-6],
    ["m", 1e-3],
    ["k", 1000],
    ["M", 1e6],
    ["G", 1e9],
    ["T", 1e12],
    ["P", 1e15],
    ["E", 1e18],
    ["Ki", 2 ** 10],
    ["Mi", 2 ** 20],
    ["Gi", 2 ** 30],
    ["Ti", 2 ** 40],
    ["Pi", 2 ** 50],
    ["Ei", 2 ** 60],
  ] as const;
  for (const [suffix, factor] of factors) {
    const parts = Result.getOrThrow(decode(`1${suffix}`));
    assert.strictEqual(quantityToNumber(parts), factor, suffix);
  }
});

it("keeps the sign, number and suffix apart so the unit is readable", () => {
  assert.deepStrictEqual(Result.getOrThrow(decode("1.5Gi")), {
    sign: "",
    unit: { _tag: "Binary", suffix: "Gi" },
    value: "1.5",
  });
  assert.deepStrictEqual(Result.getOrThrow(decode("+2E-3")), {
    sign: "+",
    unit: { _tag: "Exponent", digits: "3", marker: "E", sign: "-" },
    value: "2",
  });
});

it("decode then encode returns the same string for every quantity", () => {
  for (const text of quantities) {
    const decoded = decode(text);
    assert.isTrue(Result.isSuccess(decoded), text);
    assert.strictEqual(encode(Result.getOrThrow(decoded)), text);
  }
});

it("re-decoding an encoded quantity yields the same parts", () => {
  for (const text of quantities) {
    const parts = Result.getOrThrow(decode(text));
    const reparsed = decode(encode(parts));
    assert.isTrue(Result.isSuccess(reparsed), text);
    assert.deepStrictEqual(Result.getOrThrow(reparsed), parts);
  }
});

it("rejects strings outside the grammar", () => {
  const invalid = [
    "",
    "nonsense",
    "12Xi",
    "1B",
    "1K",
    "1.2.3",
    "1e",
    "1e+",
    "1e-",
    "1E+",
    "e3",
    "1Ki2",
    "1 Gi",
    "- 1",
    "1ii",
    "1EI",
    ".",
    "1..2",
    "1,5",
    "0x10",
    "1e1e1",
  ];
  for (const text of invalid) {
    assert.isTrue(Result.isFailure(decode(text)), text);
  }
});

it("the legacy number readers use the full grammar and never invent zero", () => {
  assert.strictEqual(parseCpuQuantity("250m"), 0.25);
  assert.strictEqual(parseCpuQuantity("1e3"), 1000);
  assert.strictEqual(parseMemoryQuantity("65536Mi"), 68_719_476_736);
  assert.isTrue(Number.isNaN(parseMemoryQuantity("nonsense")));
  assert.isTrue(Number.isNaN(parseMemoryQuantity("12Xi")));
});
