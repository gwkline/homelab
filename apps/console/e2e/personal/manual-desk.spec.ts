// oxlint-disable no-await-in-loop -- browser actions must remain sequential
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { test, expect } from "playwright/test";

const root = fileURLToPath(new URL("../../web", import.meta.url));
const built = readFileSync(path.join(root, "dist/personal-desk.html"), "utf-8");

test("manual desk is owner-gated, temporary, inert and usable", async ({
  page,
}) => {
  const observed: string[] = [];
  await page.route("https://console.example.invalid/**", async (route) => {
    const url = new URL(route.request().url());
    observed.push(url.pathname);
    if (url.pathname === "/api/personal-desk/access") {
      await route.fulfill({
        body: '{"state":"manual"}',
        contentType: "application/json",
      });
    } else if (url.pathname === "/personal-desk.html") {
      await route.fulfill({ body: built, contentType: "text/html" });
    } else if (url.pathname.startsWith("/assets/")) {
      const asset = path.join(root, "dist", url.pathname);
      await route.fulfill({ path: asset });
    } else {
      await route.abort();
    }
  });
  await page.goto("https://console.example.invalid/personal-desk.html");
  await expect(
    page.getByText("Private manual preview", { exact: false })
  ).toBeVisible();
  for (const kind of ["Decision", "Commitment", "Deadline", "Delegated"]) {
    await page.getByLabel("Title").fill(`${kind} fixture`);
    await page.getByLabel("Kind").selectOption({ label: kind });
    await page.getByLabel("Status").selectOption({ label: "Waiting" });
    await page.getByLabel("Due date (optional)").fill("2030-06-01");
    await page.getByRole("button", { name: "Add item" }).click();
    await expect(page.getByText(`${kind} fixture`)).toBeVisible();
  }
  expect(observed.filter((p) => p.startsWith("/api/"))).toEqual([
    "/api/personal-desk/access",
  ]);
  await page.reload();
  await expect(page.getByText("No items in this tab yet.")).toBeVisible();
  await expect(page.getByText("Decision fixture")).toHaveCount(0);
});

test("blocked and unavailable access never reveal the form", async ({
  page,
}) => {
  for (const status of [403, 503]) {
    await page.route("https://console.example.invalid/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/api/personal-desk/access") {
        await route.fulfill({ status });
      } else if (url.pathname === "/personal-desk.html") {
        await route.fulfill({ body: built, contentType: "text/html" });
      } else if (url.pathname.startsWith("/assets/")) {
        await route.fulfill({ path: path.join(root, "dist", url.pathname) });
      } else {
        await route.abort();
      }
    });
    await page.goto("https://console.example.invalid/personal-desk.html");
    await expect(page.getByLabel("Title")).toBeHidden();
    await expect(page.getByRole("status")).toContainText(
      status === 403 ? "Not available" : "unavailable"
    );
    await page.unrouteAll({ behavior: "wait" });
  }
});
