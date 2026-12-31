import { expect } from "playwright/test";

import { test } from "./photos-owner-fixture.ts";

const endpoint = "**/api/photos/operations";
const unknown = { state: "unknown" } as const;
const empty = {
  importProgress: unknown,
  previewBacklog: unknown,
  recovery: unknown,
};
const copy = {
  backupFailed: false,
  drillFailed: false,
  outcomes: [true],
  overdue: false,
  retest: false,
  tested: null,
};
const report = (now: number) => ({
  importProgress: {
    completed: 4,
    failed: 1,
    observedAt: now,
    state: "reported",
    status: "running",
    total: 10,
  },
  previewBacklog: {
    active: 1,
    failed: 3,
    observedAt: now,
    state: "reported",
    waiting: 2,
  },
  recovery: {
    local: { ...copy, point: now - 180 },
    observedAt: now,
    offsite: {
      ...copy,
      drillFailed: true,
      point: now - 300,
      retest: true,
      tested: now - 8_000_000,
    },
    state: "reported",
  },
});

export const testOperations = () => {
  for (const width of [390, 1440]) {
    for (const status of [401, 403]) {
      test(`Photos operations at ${width}: empty ${status} clears data and stops polling`, async ({
        library,
        page,
      }, info) => {
        await page.setViewportSize({ height: 900, width });
        await page.clock.install();
        let requests = 0;
        await page.route(endpoint, (route) => {
          requests += 1;
          return route.fulfill({ status });
        });
        await page.goto(`${library.url}/photos`);
        const operations = page.getByRole("region", { name: "Operations" });
        const tiles = page.locator(".photos-tile");
        await expect(
          page.getByText("This account is not the Photos owner.")
        ).toBeVisible();
        await page.clock.fastForward(61_000);
        await page.clock.fastForward(61_000);
        await page.clock.fastForward(61_000);
        await expect(operations).toHaveCount(0);
        await expect(tiles).toHaveCount(0);
        expect(requests).toBe(1);
        await page.screenshot({
          path: info.outputPath("photos-owner-denied.png"),
        });
      });
    }

    test(`Photos operations at ${width}: slow, failed, retried, stale and denied`, async ({
      library,
      page,
    }, info) => {
      await page.setViewportSize({ height: 900, width });
      const now = 1_800_000_000;
      await page.clock.install({ time: new Date(now * 1000) });
      const current = report(now);
      const stale = { observedAt: now - 1200, state: "stale" } as const;
      let response: object | 403 | 503 = 503;
      let requested = false;
      const first = Promise.withResolvers<boolean>();
      await page.route(endpoint, async (route) => {
        requested = true;
        await first.promise;
        await route.fulfill(
          typeof response === "number"
            ? { status: response }
            : { json: response }
        );
      });
      await page.goto(`${library.url}/photos`);
      const operations = page.getByRole("region", { name: "Operations" });
      await expect.poll(() => requested).toBe(true);
      await expect(page.locator(".photos-tile").first()).toBeVisible();
      await expect(operations).toHaveCount(0);
      first.resolve(true);
      await expect(
        operations.getByText("Unknown", { exact: true })
      ).toHaveCount(3);

      response = current;
      await page.clock.fastForward(61_000);
      await expect(
        operations.getByText("2 waiting · 1 active · 3 failed")
      ).toBeVisible();
      await expect(
        operations.getByText("4 / 10 · running · 1 failed")
      ).toBeVisible();
      await expect(
        operations.getByRole("heading", { exact: true, name: "Local" })
      ).toBeVisible();
      await expect(
        operations.getByRole("heading", { exact: true, name: "Offsite" })
      ).toBeVisible();
      await expect(operations.getByText(/Backup point:/u)).toHaveCount(2);
      await expect(
        operations.getByText("Restore drill: Not verified")
      ).toBeVisible();
      await expect(
        operations.getByText(
          /Restore drill: Failed · Last verified .+ · Retest due/u
        )
      ).toBeVisible();
      await expect(
        operations.getByText(
          "A restore drill checks the database and a bounded media sample."
        )
      ).toBeVisible();
      expect(
        await page.locator("body").evaluate((body) => body.scrollWidth)
      ).toBeLessThanOrEqual(width);
      await operations.screenshot({
        path: info.outputPath("operations-reported.png"),
      });

      response = {
        ...empty,
        previewBacklog: {
          active: 0,
          failed: 0,
          observedAt: now + 60,
          state: "reported",
          waiting: 0,
        },
      };
      await page.clock.fastForward(61_000);
      await expect(operations.getByText("0 pending")).toBeVisible();
      await expect(
        operations.getByText("Unknown", { exact: true })
      ).toHaveCount(2);

      response = {
        importProgress: stale,
        previewBacklog: stale,
        recovery: stale,
      };
      await page.clock.fastForward(61_000);
      await expect(operations.getByText(/^Stale · /u)).toHaveCount(3);
      await expect(
        operations.getByText(/^Stale · \d+ min old$/u)
      ).toBeVisible();
      await operations.screenshot({
        path: info.outputPath("operations-stale.png"),
      });

      response = 403;
      await page.clock.fastForward(61_000);
      await expect(
        page.getByText("This account is not the Photos owner.")
      ).toBeVisible();
      await expect(operations).toHaveCount(0);
    });
  }
};
