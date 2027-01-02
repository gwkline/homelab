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
  await expect(
    page.getByRole("group", { name: "Machine feed status" })
  ).toContainText("Live");
  await expect(
    page.getByRole("link", { name: /^Machines \d+ of \d+ ready/u })
  ).toHaveAttribute("href", /readiness=not-ready/u);
  await expect
    .poll(() => websocketUrls)
    .toContain(`${console.url.replace(/^http/u, "ws")}/rpc`);
  await expect
    .poll(() =>
      websocketUrls.filter((url) => url.endsWith("/rpc/overview-evidence"))
    )
    .toEqual([`${console.url.replace(/^http/u, "ws")}/rpc/overview-evidence`]);
  expect(websocketUrls).not.toContain(
    `${console.url.replace(/^http/u, "ws")}/rpc/services`
  );
  await expect(
    page.getByRole("heading", { name: "Compute use · 6 hours" })
  ).toBeVisible();
  const verifySegment = async (metric: string): Promise<void> => {
    const link = page
      .locator(".history-card")
      .getByRole("link", { name: new RegExp(`^${metric}$`, "iu") });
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
  await expect(
    page
      .locator(".overview-attention")
      .getByRole("link", { name: /sandbox\/reindex-failed/u })
  ).toBeVisible();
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
      page.getByRole("heading", { name: "Compute use · 6 hours" })
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: /^Machines \d+ of/u })
    ).toBeVisible();
    const layout = await page.evaluate(() => {
      const content = document.querySelector(".page-layout");
      const centerpiece = document.querySelector(".history-card");
      const track = document.querySelector(".history-series svg");
      if (!content || !centerpiece || !track) {
        return null;
      }
      const pageBox = content.getBoundingClientRect();
      const centerBox = centerpiece.getBoundingClientRect();
      const trackBox = track.getBoundingClientRect();
      return {
        bodyWidth: document.body.scrollWidth,
        pageRight: pageBox.right,
        trackInsideCenterpiece:
          trackBox.left >= centerBox.left && trackBox.right <= centerBox.right,
        viewport: innerWidth,
      };
    });
    expect(layout).not.toBeNull();
    expect(layout?.bodyWidth).toBeLessThanOrEqual(width);
    expect(
      layout?.trackInsideCenterpiece,
      `trend chart fits at ${width}px`
    ).toBe(true);
  }
  // oxlint-enable no-await-in-loop

  await page.setViewportSize({ height: 900, width: 1280 });
  await page.goto(`${console.url}/machines?readiness=not-ready&role=agent`);
  const table = page.getByRole("table", { name: "Machines in this cluster" });
  await expect(table.getByRole("row")).toHaveCount(2);
  await expect(table.getByRole("row", { name: /agent-3/u })).toContainText(
    "Readiness unknown"
  );
  await page.getByRole("button", { name: /Edit filter Readiness/u }).click();
  await page.getByRole("button", { name: "All readiness" }).click();
  await expect(page).toHaveURL(/role=agent/u);
  await expect(table.getByRole("row")).toHaveCount(5);
  await page.getByRole("button", { exact: true, name: "agent" }).click();
  await expect(page).toHaveURL(/\/machines\/?$/u);
  await page.getByRole("button", { name: "Unhealthy only" }).click();
  await expect(page).toHaveURL(/unhealthy=true/u);
  await expect(table.getByRole("row")).toHaveCount(2);
  await page.reload();
  await expect(page).toHaveURL(/unhealthy=true/u);
  await expect(table.getByRole("row")).toHaveCount(2);
  await page.getByRole("button", { name: /Edit filter Health/u }).click();
  await page.getByRole("button", { name: "Unhealthy only" }).click();
  await expect(table.getByRole("row")).toHaveCount(6);
  await page.goto(
    `${console.url}/machines?filter=no-such-machine&unhealthy=true`
  );
  await expect(page.locator("#main").getByRole("status")).toContainText(
    "No machines match"
  );
  await page.reload();
  await expect(page).toHaveURL(/filter=no-such-machine/u);
  await expect(page.locator("#main").getByRole("status")).toContainText(
    "No machines match"
  );
  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(page).toHaveURL(/unhealthy=true/u);
  await expect(table.getByRole("row")).toHaveCount(2);

  await page.getByRole("button", { name: /Edit filter Health/u }).click();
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
    await expect(card).toContainText("Readiness unknown");
    await expect(card.getByRole("link", { name: "agent-3" })).toBeVisible();
    expect(
      await page.evaluate(() => document.body.scrollWidth)
    ).toBeLessThanOrEqual(width);
  }
  // oxlint-enable no-await-in-loop
});

test("machine capacity disclosures and chart ranges work at desktop and mobile widths", async ({
  console,
  page,
}) => {
  await page.setViewportSize({ height: 900, width: 1280 });
  await page.goto(`${console.url}/machines`);
  const table = page.getByRole("table", { name: "Machines in this cluster" });
  await expect(
    table
      .getByRole("row")
      .filter({ has: page.getByRole("link", { exact: true, name: "server" }) })
  ).toBeVisible();
  await expect(table.getByRole("button", { name: "Capacity" })).toHaveCount(0);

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
    page.getByRole("region", { name: /Fullest volume usage/u })
  ).toBeVisible();
});

test("machine feed shows when the last known update was while reconnecting", async ({
  console,
  page,
}) => {
  await page.routeWebSocket("**/rpc", (socket) => {
    const server = socket.connectToServer();
    server.onMessage((frame) =>
      socket.send(
        typeof frame === "string"
          ? frame.replaceAll('"status":"live"', '"status":"reconnecting"')
          : frame
      )
    );
  });
  await page.goto(console.url);
  const status = page.locator(".connection-label");
  await expect(status).toContainText("Reconnecting");
  await expect(status.locator(".status-last-known")).toHaveText(
    /Last known \d/u
  );
});
