import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("root opens the live overview and capacity links preserve machine sort", async ({
  console,
  page,
}) => {
  const websocketUrls: string[] = [];
  page.on("websocket", (socket) => websocketUrls.push(socket.url()));
  await page.goto(console.url);
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Overview" })).toHaveAttribute(
    "aria-current",
    "page"
  );
  await expect(page.getByRole("status").first()).toContainText("Live");
  await expect(page.getByText(/ready machines/u)).toBeVisible();
  await expect(
    page.getByText("Service inventory isn't included in this trial.")
  ).toBeVisible();
  await expect
    .poll(() => websocketUrls)
    .toContain(`${console.url.replace(/^http/u, "ws")}/rpc`);
  expect(websocketUrls).not.toContain(
    `${console.url.replace(/^http/u, "ws")}/rpc/services`
  );
  await expect(
    page.getByRole("img", { name: /Capacity readings/u })
  ).toBeVisible();
  const verifySegment = async (metric: string): Promise<void> => {
    const label = metric === "disk" ? "PVC" : metric;
    const link = page.getByRole("link", {
      name: new RegExp(label, "iu"),
    });
    await expect(link).toHaveAttribute(
      "href",
      new RegExp(`machines\\?.*capacity=${metric}.*sort=${metric}`, "u")
    );
    await link.click();
    await expect(page).toHaveURL(
      new RegExp(`/machines\\?.*capacity=${metric}.*sort=${metric}`, "u")
    );
    await expect(
      page.getByRole("heading", {
        name: `Machines · ${metric.toUpperCase()} readings`,
      })
    ).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/$/u);
  };
  await verifySegment("cpu");
  await verifySegment("memory");
  await verifySegment("disk");
});

test("capacity summary retains unavailable labels instead of zero", async ({
  console,
  page,
}) => {
  await page.goto(console.url);
  const summary = page.locator(".capacity-text");
  await expect(summary).toContainText("CPU:");
  await expect(summary).toContainText("Memory:");
  await expect(summary).toContainText("PVC utilization:");
});

test("Overview fits viewport widths and machine filters compose through route history", async ({
  console,
  page,
}) => {
  // oxlint-disable no-await-in-loop -- each viewport is an independent layout measurement.
  for (const width of [320, 390, 1280, 1920]) {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ height: 900, width });
    await page.goto(console.url);
    await expect(
      page.getByRole("img", { name: /Capacity readings/u })
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Cluster utilization" })
    ).toBeVisible();
    await expect(
      page.getByRole("region", { name: "Machine readiness" })
    ).toBeVisible();
    const layout = await page.evaluate(() => {
      const content = document.querySelector(".page");
      const centerpiece = document.querySelector(".capacity-card");
      const ring = document.querySelector(".capacity-ring");
      if (!content || !centerpiece || !ring) {
        return null;
      }
      const pageBox = content.getBoundingClientRect();
      const centerBox = centerpiece.getBoundingClientRect();
      const ringBox = ring.getBoundingClientRect();
      return {
        bodyWidth: document.body.scrollWidth,
        pageRight: pageBox.right,
        ringInsideCenterpiece:
          ringBox.left >= centerBox.left && ringBox.right <= centerBox.right,
        viewport: innerWidth,
      };
    });
    expect(layout).not.toBeNull();
    expect(layout?.bodyWidth).toBeLessThanOrEqual(width);
    expect(
      layout?.ringInsideCenterpiece,
      `capacity ring fits at ${width}px`
    ).toBe(true);
  }
  // oxlint-enable no-await-in-loop

  await page.setViewportSize({ height: 900, width: 1280 });
  await page.goto(`${console.url}/machines?readiness=not-ready&role=agent`);
  const table = page.getByRole("table", { name: "Machines in this cluster" });
  await expect(table.getByRole("row")).toHaveCount(2);
  await expect(table.getByRole("row", { name: /agent-3/u })).toContainText(
    "NotReady"
  );
  await page.getByRole("button", { name: "All readiness" }).click();
  await expect(page).toHaveURL(/role=agent/u);
  await expect(table.getByRole("row")).toHaveCount(5);
  await page.getByRole("button", { name: "agent" }).click();
  await expect(page).toHaveURL(/\/machines\/?$/u);
  await page.getByRole("button", { name: "Unhealthy only" }).click();
  await expect(page).toHaveURL(/unhealthy=true/u);
  await expect(table.getByRole("row")).toHaveCount(2);
  await page.reload();
  await expect(page).toHaveURL(/unhealthy=true/u);
  await expect(table.getByRole("row")).toHaveCount(2);
  await page.getByRole("button", { name: "Unhealthy only" }).click();
  await expect(table.getByRole("row")).toHaveCount(6);
  await page.goto(
    `${console.url}/machines?filter=no-such-machine&unhealthy=true`
  );
  await expect(page.getByRole("status")).toContainText("No machines match");
  await page.reload();
  await expect(page).toHaveURL(/filter=no-such-machine/u);
  await expect(page.getByRole("status")).toContainText("No machines match");
  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(page).toHaveURL(/unhealthy=true/u);
  await expect(table.getByRole("row")).toHaveCount(2);

  await page.getByRole("button", { name: "Not ready" }).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/readiness=not-ready/u);
  await page.goto(`${console.url}/machines`);
  await page.getByRole("textbox", { name: "Filter machines" }).fill("agent");
  await expect(page).toHaveURL(/filter=agent/u);
  await expect(table.getByRole("row")).toHaveCount(4);
  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(page).toHaveURL(/\/machines\/?$/u);
  await page.setViewportSize({ height: 900, width: 320 });
  await page.goto(`${console.url}/machines?readiness=not-ready`);
  await expect(page.getByRole("link", { name: /agent-3/u })).toBeVisible();
  const overflow = await page.evaluate(
    () => document.body.scrollWidth > innerWidth
  );
  expect(overflow).toBe(false);
});

test("Machines table sort and text filter restore from URLs without dropping other state", async ({
  console,
  page,
}) => {
  await page.setViewportSize({ height: 900, width: 1280 });
  await page.goto(
    `${console.url}/machines?sort=status&dir=desc&unhealthy=true`
  );
  const table = page.getByRole("table", { name: "Machines in this cluster" });
  const status = table.getByRole("columnheader", { name: /Status/u });
  await expect(status).toHaveAttribute("aria-sort", "descending");
  await page.reload();
  await expect(status).toHaveAttribute("aria-sort", "descending");
  await status.getByRole("button", { name: "Sort by Status" }).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/sort=status/u);
  await expect(page).toHaveURL(/dir=asc/u);
  await expect(page).toHaveURL(/unhealthy=true/u);
  await expect(status).toHaveAttribute("aria-sort", "ascending");
  await status.getByRole("button", { name: "Sort by Status" }).click();
  await expect(page).toHaveURL(/dir=desc/u);
  await expect(status).toHaveAttribute("aria-sort", "descending");

  await page.goto(
    `${console.url}/machines?sort=invalid&dir=sideways&role=agent`
  );
  await expect(
    table.getByRole("columnheader", { name: /Machine/u })
  ).toHaveAttribute("aria-sort", "ascending");
  await expect(
    page.getByRole("textbox", { name: "Filter machines" })
  ).toHaveValue("");
  await page.getByRole("textbox", { name: "Filter machines" }).fill("agent-3");
  await expect(page).toHaveURL(/filter=agent-3/u);
  await expect(page).toHaveURL(/role=agent/u);
  await expect(page.getByRole("row", { name: /agent-3/u })).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("textbox", { name: "Filter machines" })
  ).toHaveValue("agent-3");
  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(page).not.toHaveURL(/filter=/u);
  await expect(page).toHaveURL(/role=agent/u);
  await expect(page).not.toHaveURL(/sort=invalid|dir=sideways/u);

  // oxlint-disable no-await-in-loop -- layout assertions run at each distinct viewport.
  for (const width of [320, 390]) {
    await page.setViewportSize({ height: 900, width });
    await page.goto(`${console.url}/machines?unhealthy=true`);
    const card = page
      .getByRole("link", { exact: true, name: "agent-3" })
      .locator("xpath=ancestor::li[contains(@class, 'data-table-card')]");
    await expect(card).toContainText("NotReady");
    await expect(card.getByRole("link", { name: "agent-3" })).toBeVisible();
    expect(
      await page.evaluate(() => document.body.scrollWidth)
    ).toBeLessThanOrEqual(width);
  }
  // oxlint-enable no-await-in-loop
});

test("Gallery page scroll region is keyboard reachable and scrolls", async ({
  console,
  page,
}) => {
  await page.setViewportSize({ height: 800, width: 320 });
  await page.goto(`${console.url}/gallery`);
  const overflowingIndex = await page
    .locator(".table-viewport.data-table-narrow-table")
    .evaluateAll((elements) =>
      elements.findIndex((element) => element.scrollWidth > element.clientWidth)
    );
  expect(overflowingIndex, "Gallery has an actually overflowing table").toBeGreaterThanOrEqual(0);
  const tableScroll = page
    .locator(".table-viewport.data-table-narrow-table")
    .nth(overflowingIndex);
  await page.locator("body").click({ position: { x: 1, y: 1 } });
  for (let tab = 0; tab < 200; tab += 1) {
    if (await tableScroll.evaluate((element) => element === document.activeElement)) {
      break;
    }
    await page.keyboard.press("Tab");
  }
  await expect(tableScroll).toBeFocused();
  const start = await tableScroll.evaluate((element) => element.scrollLeft);
  await page.keyboard.press("ArrowRight");
  await expect
    .poll(() => tableScroll.evaluate((element) => element.scrollLeft))
    .toBeGreaterThan(start);
  await page.keyboard.press("ArrowLeft");
  await expect
    .poll(() => tableScroll.evaluate((element) => element.scrollLeft))
    .toBe(0);
});

test("machine capacity disclosures and chart ranges work at desktop and mobile widths", async ({
  console,
  page,
}) => {
  await page.setViewportSize({ height: 900, width: 1280 });
  await page.goto(`${console.url}/machines`);
  const table = page.getByRole("table", { name: "Machines in this cluster" });
  const capacityRow = table.getByRole("row", { name: /server/u });
  await capacityRow.getByRole("button", { name: "Capacity" }).click();
  await expect(capacityRow.getByText("server capacity")).toBeVisible();
  await expect(capacityRow.getByText(/CPU: 32 cores/u)).toBeVisible();
  await expect(capacityRow.getByText(/Memory: 64.0 GiB/u)).toBeVisible();

  await page.setViewportSize({ height: 900, width: 320 });
  await page.goto(`${console.url}/machines`);
  const capacityCard = page.getByRole("link", { exact: true, name: "server" });
  const card = capacityCard.locator(
    "xpath=ancestor::li[contains(@class, 'data-table-card')]"
  );
  await card.getByText("Details", { exact: true }).click();
  await expect(card.getByText("CPU capacity")).toBeVisible();
  await expect(card.getByText("32 cores")).toBeVisible();
  await expect(card.getByText("64.0 GiB")).toBeVisible();

  await page.setViewportSize({ height: 900, width: 1280 });
  await page.goto(`${console.url}/machines/server`);
  const ranges = page.getByRole("group", { name: "Chart range" });
  await expect(ranges.getByRole("button", { name: "24h" })).toHaveAttribute(
    "aria-pressed",
    "true"
  );
  await ranges.getByRole("button", { name: "1h" }).click();
  await expect(ranges.getByRole("button", { name: "1h" })).toHaveAttribute(
    "aria-pressed",
    "true"
  );
  await expect(
    page.getByRole("region", { name: /over the last 1h/u })
  ).toHaveCount(3);
  await expect(
    page.getByRole("region", { name: /Fullest observed PVC utilization/u })
  ).toBeVisible();
});
