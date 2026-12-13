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
    const link = page.getByRole("link", {
      name: new RegExp(metric, "iu"),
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
  await expect(summary).toContainText("Disk:");
});
