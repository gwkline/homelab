import { describe, expect, it } from "vitest";

import { acceptLabel, shuffleRows } from "../src/hand-label.ts";

describe("hand-label order", () => {
  it("walks a message-id list in a seeded random order", () => {
    const ids = ["m1", "m2", "m3", "m4", "m5"];
    const first = shuffleRows(ids, 7);
    const second = shuffleRows(ids, 7);
    expect(first).toEqual(second);
    expect(first).not.toEqual(ids);
    expect([...first].toSorted()).toEqual([...ids].toSorted());
  });

  it("requires an explicit key and does not accept Enter as archive", () => {
    expect(() => acceptLabel("", "archive", false)).toThrow(/explicit/u);
    expect(acceptLabel("w", "archive", false)).toBe("wait_for_gavin");
  });
});
