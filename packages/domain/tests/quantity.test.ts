import { it } from "@effect/vitest";
import {
  parseCpuQuantity,
  parseMemoryQuantity,
} from "@homelab/domain/quantity";
import { assert } from "vitest";

it("cpu cores", () => {
  assert.deepStrictEqual(parseCpuQuantity("4"), 4);
});

it("cpu millicores", () => {
  assert.deepStrictEqual(parseCpuQuantity("250m"), 0.25);
  assert.deepStrictEqual(parseCpuQuantity("1m"), 0.001);
});

it("memory binary units", () => {
  assert.deepStrictEqual(parseMemoryQuantity("1Ki"), 1024);
  assert.deepStrictEqual(parseMemoryQuantity("1Mi"), 1_048_576);
  assert.deepStrictEqual(parseMemoryQuantity("16312384Ki"), 16_703_881_216);
  assert.deepStrictEqual(parseMemoryQuantity("1.5Gi"), 1_610_612_736);
});

it("memory decimal and bare units", () => {
  assert.deepStrictEqual(parseMemoryQuantity("1000"), 1000);
  assert.deepStrictEqual(parseMemoryQuantity("1k"), 1000);
  assert.deepStrictEqual(parseMemoryQuantity("2G"), 2_000_000_000);
});

it("unparseable quantities read as zero, never as a crash", () => {
  assert.deepStrictEqual(parseMemoryQuantity("nonsense"), 0);
  assert.deepStrictEqual(parseMemoryQuantity("12Xi"), 0);
});
