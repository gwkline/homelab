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

export const crossMonthViewer = async (page: Page, url: string) => {
  const newest = "2026-12-01";
  const empty = "2026-11-01";
  const older = "2026-10-01";
  const first = generate(newest)
    .slice(0, 18)
    .map((item) => ({ ...item, ratio: 3 }));
  const last = generate(older).slice(0, 2);
  const photosByMonth = new Map([
    [newest, first],
    [older, last],
  ]);
  const requests: string[] = [];
  await page.setViewportSize({ height: 700, width: 390 });
  await page.route("**/api/photos/immich/buckets?*", (route) =>
    route.fulfill({
      json: {
        buckets: [newest, empty, older].map((timeBucket) => ({
          count: first.length,
          timeBucket,
        })),
        state: "ready",
      },
    })
  );
  await page.route("**/api/photos/immich/bucket?*", (route) => {
    const timeBucket =
      new URL(route.request().url()).searchParams.get("timeBucket") ?? "";
    const previous = requests.includes(timeBucket);
    requests.push(timeBucket);
    if (timeBucket === older && !previous) {
      return route.fulfill({ json: { state: "unreachable" }, status: 502 });
    }
    const items = photosByMonth.get(timeBucket) ?? [];
    return route.fulfill({ json: { items, state: "ready", timeBucket } });
  });
  await page.goto(`${url}/photos`);
  await page.locator(".photos-tile").first().click();
  const dialog = page.getByRole("dialog");
  const next = dialog.getByRole("button", { name: "Next" });
  const previous = dialog.getByRole("button", { name: "Previous" });
  const media = dialog.locator(".photos-media");
  await expect(previous).toBeDisabled();
  for (const asset of first.slice(1)) {
    // oxlint-disable-next-line no-await-in-loop -- Each step depends on the preceding photo.
    await next.click();
    // oxlint-disable-next-line no-await-in-loop -- Wait for this photo before stepping again.
    await expect(media).toHaveAttribute(
      "src",
      `/api/photos/immich/assets/${asset.id}/preview`
    );
  }
  expect(requests).toEqual([newest]);
  await next.click();
  await expect(dialog.getByRole("alert")).toContainText(
    "Could not load more photos"
  );
  expect(requests).toEqual([newest, empty, older]);
  await next.click();
  await expect(media).toHaveAttribute(
    "src",
    `/api/photos/immich/assets/${last[0]?.id}/preview`
  );
  expect(requests).toEqual([newest, empty, older, older]);
  await previous.click();
  await expect(media).toHaveAttribute(
    "src",
    `/api/photos/immich/assets/${first.at(-1)?.id}/preview`
  );
  await dialog.getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { exact: true, name: "Months" }).click();
  const date = page.getByRole("slider", { name: "Jump to date" });
  await date.scrollIntoViewIfNeeded();
  const rail = await date.boundingBox();
  await date.click({
    position: { x: (rail?.width ?? 0) / 2, y: (rail?.height ?? 0) * 0.85 },
  });
  await expect(date).toHaveAttribute("aria-valuetext", "October 2026");
  await date.press("ArrowUp");
  await expect(date).toHaveAttribute("aria-valuetext", "November 2026");
  await expect(date).toHaveAttribute("aria-valuenow", "1");
  await date.press("ArrowDown");
  await expect(date).toHaveAttribute("aria-valuetext", "October 2026");
};

export const scaleArchive = async (
  page: Page,
  shrinkNewest?: Promise<unknown>
) => {
  const requested: string[] = [];
  await page.route("**/api/photos/immich/buckets?*", (route) =>
    route.fulfill({ json: { buckets, state: "ready" } })
  );
  await page.route("**/api/photos/immich/bucket?*", async (route) => {
    const timeBucket =
      new URL(route.request().url()).searchParams.get("timeBucket") ?? "";
    requested.push(timeBucket);
    const items = generate(timeBucket);
    if (shrinkNewest && timeBucket === "2026-12-01") {
      await shrinkNewest;
      return route.fulfill({
        json: { items: items.slice(0, 1), state: "ready", timeBucket },
      });
    }
    return route.fulfill({
      json: { items, state: "ready", timeBucket },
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

export const anchorOnHydration = async (page: Page, url: string) => {
  const newest = Promise.withResolvers<null>();
  await page.setViewportSize({ height: 900, width: 1440 });
  const requested = await scaleArchive(page, newest.promise);
  const run = async () => {
    await page.goto(`${url}/photos`);
    const timeline = page.getByRole("region", {
      name: "Photo archive timeline",
    });
    await expect.poll(() => requested).toContain("2026-12-01");
    await page.getByRole("button", { exact: true, name: "Months" }).click();
    await expect(timeline).toHaveAttribute("data-zoom", "months");
    await page.getByRole("button", { exact: true, name: "Days" }).click();
    await expect(timeline).toHaveAttribute("data-zoom", "days");
    await page
      .getByRole("combobox", { name: "Go to month or year" })
      .selectOption("2026-11-01");
    const anchor = timeline.locator('[data-month="2026-11-01"] h2');
    await expect(
      timeline.locator('[data-month="2026-11-01"] .photos-tile').first()
    ).toBeVisible();
    const top = await timeline.evaluate((node) => node.scrollTop);
    const bounds = await anchor.boundingBox();
    const y = bounds?.y ?? Infinity;
    expect(top).toBeGreaterThan(1000);
    newest.resolve(null);
    await expect
      .poll(() => timeline.evaluate((node) => node.scrollTop))
      .toBeLessThan(top - 1000);
    await expect
      .poll(async () => {
        const current = await anchor.boundingBox();
        return Math.abs((current?.y ?? -Infinity) - y);
      })
      .toBeLessThan(4);
    expect(requested.filter((month) => month === "2026-12-01")).toEqual([
      "2026-12-01",
    ]);
  };
  await run().finally(() => newest.resolve(null));
};

export const returnToCachedMonth = async (page: Page, requested: string[]) => {
  const destination = "2017-01-01";
  const picker = page.getByRole("combobox", { name: "Go to month or year" });
  const visit = async (timeBucket: string) => {
    await picker.evaluate((node, key) => {
      if (node instanceof HTMLSelectElement) {
        node.value = key;
        node.dispatchEvent(new Event("change", { bubbles: true }));
      }
    }, timeBucket);
    await page
      .locator(`[data-month="${timeBucket}"] .photos-tile`)
      .first()
      .waitFor({ state: "attached" });
  };
  for (const month of buckets) {
    // oxlint-disable-next-line no-await-in-loop -- Wait for each month to enter the cache before leaving.
    await visit(month.timeBucket);
  }
  const visits = requested.length;
  await visit(destination);
  await visit(buckets[0]?.timeBucket ?? "");
  expect(new Set(requested).size).toBe(buckets.length);
  expect(requested).toHaveLength(visits);
  expect(requested).toHaveLength(buckets.length);
  process.stdout.write(
    `120-month round trip: ${requested.length} total requests, 0 repeats\n`
  );
};

export const scrollMetrics = async (
  page: Page,
  viewport: Locator,
  width: number
) => {
  const session = await page.context().newCDPSession(page);
  await session.send("Performance.enable", { timeDomain: "threadTicks" });
  await session.send("HeapProfiler.collectGarbage");
  const baseline = await session.send("Runtime.getHeapUsage");
  const scriptTime = async () => {
    const { metrics } = await session.send("Performance.getMetrics");
    return (
      metrics.find(({ name }) => name === "ScriptDuration")?.value ?? Infinity
    );
  };
  const before = await scriptTime();
  const metrics = await viewport.evaluate(async (node) => {
    const frames: number[] = [];
    const start = node.scrollTop;
    const done = Promise.withResolvers<null>();
    let last = 0;
    let peak = 0;
    let domNodes = 0;
    const sample = (now: number) => {
      if (last !== 0) {
        frames.push(now - last);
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
    return {
      distance: start - node.scrollTop,
      domNodes,
      maxTiles: peak,
      p95Ms: frames.toSorted((a, b) => a - b)[132] ?? Infinity,
    };
  });
  const scriptMsPerStep = (1000 * ((await scriptTime()) - before)) / 140;
  await session.send("HeapProfiler.collectGarbage");
  const heap = await session.send("Runtime.getHeapUsage");
  await session.detach();
  const heapGrowth = Math.max(0, heap.usedSize - baseline.usedSize);
  process.stdout.write(
    `${JSON.stringify({
      archiveAssets: buckets.length * count,
      heapGrowthMiB: Math.round((10 * heapGrowth) / 1_048_576) / 10,
      heapMiB: Math.round((10 * heap.usedSize) / 1_048_576) / 10,
      scriptMsPerStep,
      width,
      ...metrics,
    })}\n`
  );
  expect(metrics.distance).toBeGreaterThan(50_000);
  expect(metrics.maxTiles).toBeLessThanOrEqual(250);
  expect(metrics.maxTiles).toBeGreaterThan(0);
  expect(metrics.domNodes).toBeLessThanOrEqual(2000);
  expect(scriptMsPerStep).toBeLessThanOrEqual(12);
  expect(heapGrowth).toBeLessThanOrEqual(64 * 1_048_576);
};
