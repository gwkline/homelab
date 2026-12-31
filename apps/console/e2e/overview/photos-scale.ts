import { expect } from "playwright/test";
import type { Locator, Page } from "playwright/test";

const count = 840;
const thumbhashes = [
  "Y3gKJZZ3eHePeIiFd3iHeYePdfdY",
  "48gJNYx3eHePeIeFeHiHeYePhQin",
  "o6cJTY53eHePd4iFeHiHeYhwigin",
];
const buckets = Array.from({ length: 120 }, (_, i) => ({
  count,
  timeBucket: `${2026 - Math.floor(i / 12)}-${String(12 - (i % 12)).padStart(2, "0")}-01`,
}));

const generate = (month: string) =>
  Array.from({ length: count }, (_, i) => ({
    durationMs: null,
    favorite: i % 9 === 0,
    id: `b0000000-0000-4000-8000-${month.slice(0, 7).replace("-", "")}${String(i).padStart(6, "0")}`,
    owned: true,
    place: null,
    ratio: [1.5, 0.75, 1.333, 1.777, 1][i % 5] ?? 1,
    takenAt: `${month.slice(0, 7)}-${String(28 - Math.floor(i / 30)).padStart(2, "0")}T11:00:00`,
    thumbhash: thumbhashes[i % thumbhashes.length] ?? null,
    type: "image",
  }));

const artwork = (hue: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 250"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="hsl(${hue},65%,68%)"/><stop offset="1" stop-color="hsl(${(hue + 44) % 360},60%,38%)"/></linearGradient></defs><path fill="url(#g)" d="M0 0h360v250H0z"/><circle cx="255" cy="62" r="34" fill="hsl(${(hue + 38) % 360},90%,86%)"/><path d="M0 221 98 102l66 71 64-34 132 92v19H0Z" fill="hsl(${(hue + 162) % 360},31%,28%)"/><path d="m0 243 156-59 70 66H0Z" fill="hsl(${(hue + 190) % 360},38%,18%)"/></svg>`;

export const scaleArchive = async (page: Page) => {
  const requested: string[] = [];
  await page.route("**/api/photos/immich/buckets?*", (route) =>
    route.fulfill({ json: { buckets, state: "ready" } })
  );
  await page.route("**/api/photos/immich/bucket?*", (route) => {
    const timeBucket =
      new URL(route.request().url()).searchParams.get("timeBucket") ?? "";
    requested.push(timeBucket);
    return route.fulfill({
      json: { items: generate(timeBucket), state: "ready", timeBucket },
    });
  });
  await page.route("**/api/photos/immich/assets/*/thumbnail", (route) => {
    const index = Number(
      new URL(route.request().url()).pathname.split("/").at(-2)?.slice(-5) ?? 0
    );
    return route.fulfill({
      body: artwork((index * 41) % 360),
      contentType: "image/svg+xml",
    });
  });
  return requested;
};

export const scrollMetrics = async (
  page: Page,
  viewport: Locator,
  width: number
) => {
  const session = await page.context().newCDPSession(page);
  const metrics = await viewport.evaluate(async (node) => {
    const frames: number[] = [];
    const start = node.scrollTop;
    const done = Promise.withResolvers<number>();
    let last = 0;
    let peak = 0;
    const sample = (now: number) => {
      if (last !== 0) {
        frames.push(now - last);
      }
      last = now;
      peak = Math.max(peak, node.querySelectorAll(".photos-tile").length);
      if (frames.length < 35) {
        node.scrollTop = start - frames.length * 28;
        requestAnimationFrame(sample);
      } else {
        done.resolve(peak);
      }
    };
    requestAnimationFrame(sample);
    const maxTiles = await done.promise;
    return {
      domNodes: document.querySelectorAll("*").length,
      maxTiles,
      p95Ms: frames.toSorted((a, b) => a - b)[33],
    };
  });
  const heap = await session.send("Runtime.getHeapUsage");
  await session.detach();
  process.stdout.write(
    `${JSON.stringify({
      archiveAssets: buckets.length * count,
      heapMiB: Math.round((10 * heap.usedSize) / 1_048_576) / 10,
      width,
      ...metrics,
    })}\n`
  );
  expect(metrics.maxTiles).toBeLessThan(250);
  expect(metrics.maxTiles).toBeGreaterThan(0);
  expect(heap.usedSize).toBeGreaterThan(0);
};
