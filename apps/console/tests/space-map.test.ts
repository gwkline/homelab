import { expect, it } from "vitest";

import { partition } from "../web/src/storage/space-map.ts";

it("covers the map without overlap and keeps tile areas proportional", () => {
  expect(partition([])).toEqual([]);
  for (const sizes of [[42], [68, 18, 8], [500, 4, 4, 3, 2, 1, 1, 1, 100]]) {
    const total = sizes.reduce((sum, n) => sum + n, 0);
    const boxes = partition(sizes);
    expect(boxes).toHaveLength(sizes.length);
    for (const [index, box] of boxes.entries()) {
      const { left, top, width, height } = box;
      expect(width * height).toBeCloseTo(
        (10_000 * (sizes[index] ?? 0)) / total
      );
      expect(left).toBeGreaterThanOrEqual(0);
      expect(top).toBeGreaterThanOrEqual(0);
      expect(left + width).toBeLessThanOrEqual(100 + 1e-6);
      expect(top + height).toBeLessThanOrEqual(100 + 1e-6);
      for (const prior of boxes.slice(0, index)) {
        expect(
          prior.left + prior.width <= left || prior.top + prior.height <= top
        ).toBe(true);
      }
    }
  }
});
