import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("Volume detail restores the filtered map after a reload", async ({
  console,
  page,
}) => {
  await page.goto(
    `${console.url}/storage?namespace=agents&node=server&filter=console&range=6h&sort=used&dir=desc`
  );
  const map = page.getByRole("region", { name: "Space by app volume" });
  await map.getByRole("link", { name: /console-data/u }).click();
  const facts = page.locator(".volume-facts");
  await expect(facts).toContainText("68.0 GiB");
  await expect(facts).toContainText("60.0 GiB");
  await expect(facts).toContainText("53.1%");
  const summary = page.locator(".volume-change");
  await expect(summary).toContainText("3.0 GiB more used");
  await expect(summary).toContainText("68.0 GiB → 71.0 GiB");
  await expect(page.locator(".storage-detail-heading")).toContainText(
    "Snapshot ·"
  );
  await page.reload();
  await page.getByRole("button", { name: "Close detail" }).click();
  await expect(map.getByRole("link", { name: /console-data/u })).toBeFocused();
  const search = new URL(page.url()).searchParams;
  expect(Object.fromEntries(search)).toEqual({
    dir: "desc",
    filter: "console",
    namespace: "agents",
    node: "server",
    range: "6h",
    sort: "used",
  });
});

test("Smaller volumes remain reachable by keyboard on narrow screens", async ({
  console,
  page,
}) => {
  await page.setViewportSize({ height: 844, width: 320 });
  const extras = Array.from({ length: 10 }, (_, index) => ({
    claim: `small-${index}`,
    namespace: "archive",
    observations: [
      {
        available: { _tag: "missing" },
        capacity: { _tag: "missing" },
        growthBytes24h: { _tag: "missing" },
        lastObservedAt: { _tag: "missing" },
        node: null,
        used: { _tag: "observed", value: 1024 * (index + 1) },
      },
    ],
  }));
  await page.routeWebSocket("**/rpc", (socket) => {
    const upstream = socket.connectToServer();
    upstream.onMessage((frame) =>
      socket.send(
        typeof frame === "string"
          ? frame.replaceAll(
              '"volumes":[{',
              `"volumes":[${JSON.stringify(extras).slice(1, -1)},{`
            )
          : frame
      )
    );
  });
  await page.goto(`${console.url}/storage`);
  const map = page.getByRole("region", { name: "Space by app volume" });
  const more = map.locator("summary");
  await expect(more).toContainText("5 more");
  await more.press("Enter");
  const smallest = map.getByRole("link", { name: /small-0/u });
  await expect(smallest).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth)
  ).toBeLessThanOrEqual(320);
  await smallest.press("Enter");
  await expect(
    page.getByRole("region", { name: "archive/small-0" })
  ).toBeVisible();
  const title = page.locator("#storage-detail-title");
  await expect(title).toBeFocused();
  await title.press("Escape");
  await expect(smallest).toBeFocused();
  await expect(smallest).toBeInViewport();
  await map.getByRole("button", { name: "Growth" }).click();
  await expect(map).toContainText(
    "3 of 3 grew over 24h · 10 without comparison"
  );
  await expect(map.getByRole("link")).toHaveCount(3);
});

test("growth map compares increases and preserves scope through volume history", async ({
  console,
  page,
}) => {
  await page.setViewportSize({ height: 844, width: 390 });
  await page.goto(`${console.url}/storage?range=6h&node=server`);
  const map = page.getByRole("region", { name: "Space by app volume" });
  await map.getByRole("button", { name: "Growth" }).click();
  await expect(map).toContainText("2 of 2 grew over 6h");
  const largest = map.getByRole("link").first();
  await expect(largest).toContainText("console-data");
  await expect(largest).toContainText("+3.0 GiB");
  await expect(map.getByRole("link", { name: /cache-data/u })).toHaveCount(0);
  await largest.click();
  await page.reload();
  await page.getByRole("button", { name: "Close detail" }).click();
  await expect(
    map.getByRole("button", { name: "Growth", pressed: true })
  ).toBeVisible();
  await expect(largest).toBeFocused();
  await map.getByRole("button", { name: "Used" }).click();
  await expect(largest).toContainText("68.0 GiB");
});
