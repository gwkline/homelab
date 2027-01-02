import type { BucketAsset } from "@homelab/api/photos";
import { assert, it } from "vitest";

import {
  activeBlock,
  archiveLayout,
  initialArchive,
  moveViewport,
  reposition,
  updateMonth,
} from "../web/src/photos/photos-archive.ts";
import {
  estimateBucketHeight,
  groupBucketsByYear,
  inWindow,
  interpolatedHeight,
  packJustifiedRows,
  targetHeight,
} from "../web/src/photos/photos-layout.ts";
import { decodeThumbhash } from "../web/src/photos/photos-thumbhash.ts";

const hash = "Y3gKJZZ3eHePeIiFd3iHeYePdfdY";

it("interpolates adjacent row and card heights without extending past the zoom range", () => {
  for (const width of [390, 1440]) {
    const days = targetHeight(width, "days");
    const cozy = targetHeight(width, "cozy");
    const dense = targetHeight(width, "dense");
    assert.strictEqual(interpolatedHeight(width, "days", 0), days);
    assert.strictEqual(
      interpolatedHeight(width, "days", 0.5),
      (days + cozy) / 2
    );
    assert.strictEqual(
      interpolatedHeight(width, "cozy", 0.5),
      (cozy + dense) / 2
    );
    assert.strictEqual(
      interpolatedHeight(width, "dense", -0.5),
      (cozy + dense) / 2
    );
    assert.strictEqual(interpolatedHeight(width, "dense", 0.5), dense);
    const month = interpolatedHeight(width, "months", 0);
    assert.strictEqual(
      interpolatedHeight(width, "months", 0.5),
      (month + days) / 2
    );
  }
});
const photo = (index: number): BucketAsset => ({
  durationMs: null,
  favorite: false,
  id: String(index),
  owned: true,
  place: null,
  ratio: 0.5 + (index % 7) / 3,
  takenAt: `2026-02-${String(1 + (Math.floor(index / 30) % 28)).padStart(2, "0")}T12:00:00`,
  thumbhash: null,
  type: "image",
});

it("justifies complete rows while preserving ratios and leaving the widow unstretched", () => {
  const items = Array.from({ length: 11 }, () => ({ ratio: 1 }));
  for (const width of [390, 1440]) {
    const rows = packJustifiedRows(items, width, 130, 4);
    assert.lengthOf(
      rows.flatMap((row) => row.items),
      items.length
    );
    for (const row of rows.slice(0, -1)) {
      assert.closeTo(
        row.widths.reduce((a, b) => a + b, 0) + 4 * (row.items.length - 1),
        width,
        0.001
      );
      for (const itemWidth of row.widths) {
        assert.closeTo(itemWidth / row.height, 1, 0.001);
      }
    }
  }
  const rows = packJustifiedRows(
    [{ ratio: 1 }, { ratio: 1 }, { ratio: 1 }, { ratio: 1 }],
    390,
    130,
    4
  );
  assert.strictEqual(rows.at(-1)?.height, 130);
  assert.deepEqual(packJustifiedRows([], 390, 100, 4), []);
  assert.deepEqual(packJustifiedRows([{ ratio: 1 }], 0, 100, 4), []);
});

it("substitutes missing ratios and clamps extremes", () => {
  const [row] = packJustifiedRows(
    [{ ratio: Number.NaN }, { ratio: 0.1 }, { ratio: 20 }],
    1440,
    100,
    4
  );
  assert.deepEqual(row?.widths.map(Math.round), [133, 40, 300]);
});

const buckets = [
  { count: 42, timeBucket: "2026-02-01" },
  { count: 19, timeBucket: "2026-01-01" },
  { count: 11, timeBucket: "2017-01-01" },
];

it("groups all years and estimates larger or denser buckets deterministically", () => {
  assert.deepEqual(
    groupBucketsByYear(buckets).map(({ count, year }) => [year, count]),
    [
      ["2026", 61],
      ["2017", 11],
    ]
  );
  assert.deepEqual(groupBucketsByYear([]), []);
  const height = estimateBucketHeight(840, 390, "days");
  assert.isAbove(height, estimateBucketHeight(42, 390, "days"));
  assert.isAbove(height, estimateBucketHeight(840, 390, "dense"));
  assert.isAbove(height, estimateBucketHeight(840, 1440, "days"));
});

it("compensates for height changes above a viewport and anchors zoom on the focal row", () => {
  const initial = initialArchive("", "days");
  const before = archiveLayout(buckets, initial);
  const top = (before.blocks[1]?.top ?? 0) + 40;
  const previous = { ...initial, viewport: { ...initial.viewport, top } };
  const next = {
    ...previous,
    entries: {
      "2026-02-01": { items: [photo(0)], retry: 0, unavailable: false },
    },
  };
  const shifted = reposition(buckets, previous, next, { id: null, y: 0 }, null);
  const after = archiveLayout(buckets, next);
  assert.strictEqual(shifted.viewport.top, (after.blocks[1]?.top ?? 0) + 40);
  const hydrated = {
    ...initial,
    entries: {
      "2026-02-01": {
        items: Array.from({ length: 42 }, (_, i) => photo(i)),
        retry: 0,
        unavailable: false,
      },
    },
  };
  const row = archiveLayout(buckets, hydrated).blocks[0]?.month?.photos.get(
    "14"
  );
  assert.isDefined(row);
  const focalY = 220;
  const old = {
    ...hydrated,
    viewport: { ...hydrated.viewport, top: (row?.top ?? 0) - focalY },
  };
  const zoomed = reposition(
    buckets,
    old,
    { ...old, zoom: "cozy" },
    { id: "14", y: focalY },
    null
  );
  const zoomedRow = archiveLayout(buckets, zoomed).blocks[0]?.month?.photos.get(
    "14"
  );
  assert.closeTo((zoomedRow?.top ?? 0) - zoomed.viewport.top, focalY, 0.01);
});

it("decodes a synthetic ThumbHash and rejects malformed or truncated payloads", () => {
  const pixels = decodeThumbhash(hash);
  assert.lengthOf(pixels ?? [], 16 * 16 * 4);
  assert.strictEqual(pixels?.[3], 255);
  assert.notDeepEqual(pixels?.slice(0, 3), pixels?.slice(-4, -1));
  assert.isNull(decodeThumbhash("%%%"));
  assert.isNull(decodeThumbhash(hash.slice(0, 8)));
});

it("zooms from a short overview into the newest visible period", () => {
  const initial = initialArchive("", "months");
  const before = {
    ...initial,
    viewport: { ...initial.viewport, height: 1200 },
  };
  const focus = { id: null, y: before.viewport.height / 2 };
  const after = reposition(
    buckets,
    before,
    { ...before, zoom: "days" },
    focus,
    null
  );
  assert.strictEqual(after.viewport.top, 0);
});

it("keeps a clamped jump selected until the viewport scrolls elsewhere", () => {
  const before = initialArchive("", "months");
  const key = buckets.at(-1)?.timeBucket ?? "";
  const focus = { id: null, y: 0 };
  const after = reposition(buckets, before, before, focus, key);
  const { blocks } = archiveLayout(buckets, after);
  assert.strictEqual(after.viewport.top, 0);
  assert.strictEqual(activeBlock(blocks, after)?.key, key);
  assert.strictEqual(
    moveViewport(after, { ...after.viewport, width: 480 }, buckets).selected,
    key
  );
  assert.isNull(
    moveViewport(after, { ...after.viewport, top: 2 }, buckets).selected
  );
  assert.isUndefined(activeBlock([], after));
});

it("retains a touched month and evicts the least recently used at the limit", () => {
  const month = { items: [photo(0)], retry: 0, unavailable: false };
  const keys = Array.from({ length: 151 }, (_, i) => `${2026 - i}-01-01`);
  const [first = "", second = ""] = keys;
  let { entries } = initialArchive("", "days");
  for (const key of keys.slice(0, 150)) {
    entries = updateMonth(entries, key, month);
  }
  const index = keys.map((timeBucket) => ({ count: 1, timeBucket }));
  const initial = { ...initialArchive("", "days"), entries };
  const visited = moveViewport(initial, { ...initial.viewport, top: 2 }, index);
  const bounded = updateMonth(visited.entries, keys[150] ?? "", month);
  assert.lengthOf(Object.keys(bounded), 150);
  assert.strictEqual(bounded[first], month);
  assert.notProperty(bounded, second);
});

it("indexes 100,800 photos and lays out a cold destination below a 60 Hz frame", () => {
  const archive = Array.from({ length: 120 }, (_, index) => ({
    count: 840,
    timeBucket: `${2026 - Math.floor(index / 12)}-${String(12 - (index % 12)).padStart(2, "0")}-01`,
  }));
  const target = archive.at(-1)?.timeBucket ?? "";
  const assets = Array.from({ length: 840 }, (_, index) => photo(index));
  const initial = initialArchive("", "days");
  const timings = [];
  for (let repeat = 0; repeat < 7; repeat += 1) {
    const start = performance.now();
    const state = {
      ...initial,
      entries: {
        [target]: { items: [...assets], retry: 0, unavailable: false },
      },
    };
    const geometry = archiveLayout(archive, state);
    const bucket = geometry.blocks.at(-1);
    const visible = inWindow(bucket?.month?.rows ?? [], 0, 1150);
    assert.isBelow(visible.length, 25);
    assert.isAbove(visible.length, 0);
    timings.push(performance.now() - start);
  }
  const median = timings.toSorted((a, b) => a - b)[3] ?? Infinity;
  assert.isBelow(median, 1000 / 60);
});
