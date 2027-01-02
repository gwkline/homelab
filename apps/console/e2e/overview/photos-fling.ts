import { expect } from "playwright/test";
import type { Locator, Page } from "playwright/test";

export const scrollMetrics = async (
  page: Page,
  viewport: Locator,
  width: number,
  archiveAssets: number
) => {
  const session = await page.context().newCDPSession(page);
  await session.send("HeapProfiler.collectGarbage");
  const baseline = await session.send("Runtime.getHeapUsage");
  const metrics = await viewport.evaluate(async (node) => {
    const measure = "photos:archive-view";
    performance.clearMeasures(measure);
    const frames: number[] = [];
    const start = node.scrollTop;
    const done = Promise.withResolvers<null>();
    let last = 0;
    let peak = 0;
    let domNodes = 0;
    let blankFrames = 0;
    const blankSamples: unknown[] = [];
    const sample = (now: number) => {
      if (last !== 0) {
        frames.push(now - last);
        const visible = node.getBoundingClientRect();
        const hasPreview = [
          ...node.querySelectorAll(".photos-tile, .photos-loading-row > span"),
        ].some((tile) => {
          const rect = tile.getBoundingClientRect();
          const background = getComputedStyle(tile).backgroundImage;
          return (
            rect.top < visible.bottom &&
            rect.bottom > visible.top &&
            rect.left < visible.right &&
            rect.right > visible.left &&
            rect.width > 0 &&
            rect.height > 0 &&
            background !== "none"
          );
        });
        if (!hasPreview) {
          blankFrames += 1;
          if (blankSamples.length < 5) {
            blankSamples.push({
              frame: frames.length,
              mounted: [
                ...node.querySelectorAll<HTMLElement>(".photos-month"),
              ].map((month) => [
                month.dataset.month,
                month.getBoundingClientRect().top - visible.top,
                month.querySelectorAll(
                  ".photos-tile, .photos-loading-row > span"
                ).length,
              ]),
              top: node.scrollTop,
            });
          }
        }
      }
      last = now;
      peak = Math.max(peak, node.querySelectorAll(".photos-tile").length);
      domNodes = Math.max(domNodes, document.querySelectorAll("*").length);
      if (frames.length < 140) {
        node.scrollTop = start - frames.length * node.clientHeight * 1.1;
        requestAnimationFrame(sample);
      } else {
        done.resolve(null);
      }
    };
    requestAnimationFrame(sample);
    await done.promise;
    const views = performance
      .getEntriesByName(measure, "measure")
      .map(({ duration }) => duration)
      .toSorted((a, b) => a - b);
    performance.clearMeasures(measure);
    return {
      blankFrames,
      blankSamples,
      distance: start - node.scrollTop,
      domNodes,
      frames: frames.length,
      maxTiles: peak,
      p95Ms: frames.toSorted((a, b) => a - b)[132] ?? Infinity,
      viewCount: views.length,
      viewP95Ms: views[Math.ceil(views.length * 0.95) - 1] ?? Infinity,
    };
  });
  await session.send("HeapProfiler.collectGarbage");
  const heap = await session.send("Runtime.getHeapUsage");
  await session.detach();
  const heapGrowth = Math.max(0, heap.usedSize - baseline.usedSize);
  process.stdout.write(
    `${JSON.stringify({
      archiveAssets,
      heapGrowthMiB: Math.round((10 * heapGrowth) / 1_048_576) / 10,
      heapMiB: Math.round((10 * heap.usedSize) / 1_048_576) / 10,
      width,
      ...metrics,
    })}\n`
  );
  expect(metrics.distance).toBeGreaterThan(50_000);
  expect(metrics.blankFrames).toBe(0);
  expect(metrics.maxTiles).toBeLessThanOrEqual(250);
  expect(metrics.maxTiles).toBeGreaterThan(0);
  expect(metrics.domNodes).toBeLessThanOrEqual(2000);
  expect(metrics.viewCount).toBeGreaterThanOrEqual(60);
  expect(metrics.viewP95Ms).toBeLessThanOrEqual(5);
  expect(heapGrowth).toBeLessThanOrEqual(64 * 1_048_576);
};
