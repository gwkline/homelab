import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

const observedGiB = (gib: number) => ({
  _tag: "observed",
  value: gib * 1024 ** 3,
});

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

test("Closing history returns focus to the machine row that opened it", async ({
  console,
  page,
}) => {
  const extra = {
    claim: "multi-machine",
    namespace: "agents",
    observations: ["agent-1", "server"].map((node) => ({
      available: observedGiB(12),
      capacity: observedGiB(16),
      growthBytes24h: { _tag: "missing" },
      lastObservedAt: { _tag: "missing" },
      node,
      used: observedGiB(node === "server" ? 4 : 3),
    })),
  };
  await page.routeWebSocket("**/rpc", (socket) => {
    const upstream = socket.connectToServer();
    upstream.onMessage((frame) =>
      socket.send(
        typeof frame === "string"
          ? frame.replaceAll(
              '"volumes":[{',
              `"volumes":[${JSON.stringify(extra)},{`
            )
          : frame
      )
    );
  });
  await page.setViewportSize({ height: 900, width: 1280 });
  await page.goto(`${console.url}/storage`);
  const rowLink = page
    .getByRole("table", { name: "Application volumes on server" })
    .getByRole("link", { name: "agents/multi-machine" });
  await rowLink.press("Enter");
  await expect(page).toHaveURL(/node=server/u);
  await page.getByRole("button", { name: "Close detail" }).click();
  await expect(rowLink).toBeFocused();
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

test("Closing history finds the growth tile after its machine changes", async ({
  console,
  page,
}) => {
  await page.goto(
    `${console.url}/storage?map=growth&range=6h&namespace=agents&claim=console-data&node=agent-1`
  );
  await page.getByRole("button", { name: "Close detail" }).click();
  const tile = page
    .getByRole("region", { name: "Space by app volume" })
    .getByRole("link", { name: /console-data/u });
  await expect(tile).toHaveAttribute("href", /node=server/u);
  await expect(tile).toBeFocused();
});

test("Storage groups duplicate usage without hiding distinct volume usage", async ({
  console,
  page,
}, testInfo) => {
  const sibling = (
    claim: string,
    node: string,
    capacity: number,
    available: number,
    used: number
  ) => ({
    claim,
    namespace: "agents",
    observations: [
      {
        available: observedGiB(available),
        capacity: observedGiB(capacity),
        growthBytes24h: { _tag: "missing" },
        lastObservedAt: { _tag: "missing" },
        node,
        used: observedGiB(used),
      },
    ],
  });
  const siblings = [
    sibling("console-shared", "server", 128, 60, 68),
    sibling("console-distinct", "server", 128, 60, 5),
    sibling("cache-shared", "agent-1", 32, 24, 3),
  ];
  await page.routeWebSocket("**/rpc", (socket) => {
    const upstream = socket.connectToServer();
    upstream.onMessage((frame) =>
      socket.send(
        typeof frame === "string"
          ? frame.replaceAll(
              '"volumes":[{',
              `"volumes":[${JSON.stringify(siblings).slice(1, -1)},{`
            )
          : frame
      )
    );
  });
  await page.setViewportSize({ height: 1000, width: 1280 });
  await page.goto(`${console.url}/storage?range=6h`);
  const map = page.getByRole("region", { name: "Space by app volume" });
  const sharedTile = map.getByRole("link", {
    name: /server · shared disk \(2 volumes\)/u,
  });
  await expect(sharedTile).toContainText("68.0 GiB");
  await expect(map).toContainText("2 shared-disk volumes grouped");
  await expect(
    map.getByRole("link", { name: /console-data|console-shared/u })
  ).toHaveCount(0);
  await expect(
    map.getByRole("link", { name: /console-distinct/u })
  ).toBeVisible();
  await expect(map.getByRole("link", { name: /cache-data/u })).toBeVisible();
  await expect(map.getByRole("link", { name: /cache-shared/u })).toBeVisible();
  await expect(
    page.getByText(
      "2 volumes report shared disk capacity. Each estimated disk is counted once."
    )
  ).toBeVisible();
  await expect(
    page.getByText(
      "3 volumes report shared disk capacity. Each estimated disk is counted once."
    )
  ).toBeVisible();
  const table = page.getByRole("table", { name: /^Application volumes on /u });
  await expect(
    table
      .getByRole("row", { name: /console-data/u })
      .getByText("Shared disk", { exact: true })
  ).toHaveCount(2);
  await expect(
    table
      .getByRole("row", { name: /console-distinct/u })
      .getByText("Shared disk", { exact: true })
  ).toHaveCount(1);
  await expect(
    table
      .getByRole("row", { name: /cache-data/u })
      .getByText("Shared disk", { exact: true })
  ).toHaveCount(1);
  await page.screenshot({
    fullPage: true,
    path: testInfo.outputPath("shared-disk-desktop.png"),
  });

  await sharedTile.click();
  expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({
    node: "server",
    range: "6h",
  });
  await expect(table.getByRole("row", { name: /cache-data/u })).toHaveCount(0);
  await map.getByRole("button", { name: "Growth" }).click();
  await expect(sharedTile).toHaveCount(0);
  await expect(map.getByRole("link", { name: /console-data/u })).toBeVisible();
  await map.getByRole("button", { name: "Used" }).click();
  await expect(sharedTile).toBeVisible();

  await page.setViewportSize({ height: 844, width: 390 });
  const card = page
    .locator(".storage-card")
    .filter({ hasText: "agents/console-data" });
  await expect(card.getByText("Shared disk", { exact: true })).toHaveCount(2);
  await expect(
    page.locator(".storage-machine .storage-table-wrap").first()
  ).toBeHidden();
  await page.screenshot({
    fullPage: true,
    path: testInfo.outputPath("shared-disk-mobile.png"),
  });
  await sharedTile.press("Enter");
  await expect(page).toHaveURL(/#storage-volumes$/u);
  await expect(
    page.getByRole("heading", { name: "Application volumes" })
  ).toBeInViewport();
  await page
    .getByRole("textbox", { name: "Filter volumes" })
    .fill("not-a-claim");
  await expect(page.getByText("No volumes match these filters.")).toBeVisible();
  await expect(page.getByText(/report.*shared disk capacity/u)).toHaveCount(0);
});
