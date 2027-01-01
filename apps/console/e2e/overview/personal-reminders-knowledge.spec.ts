import { expect } from "playwright/test";
import type { Page } from "playwright/test";

import { test } from "../parity/harness.ts";
import { verifyKnowledgePollingRecovery } from "./personal-knowledge-recovery.ts";

const inboxPath = "**/api/personal-reminders/inbox";
const statusPath = "**/api/personal/knowledge/status";
const searchPath = "**/api/personal/knowledge/search";
const eventKey = `reminder-${"a".repeat(64)}`;
const opaqueRef = `opaque-${"b".repeat(64)}`;
const query = "synthetic timetable";
const status = {
  lagMs: 42,
  lastVerifiedSyncAt: "2027-01-01T12:00:00.000Z",
  status: "fresh",
};
const hits = [
  {
    citation: {
      chunkId: "chunk-1",
      endLine: 7,
      recordId: "record-1",
      revision: "rev-3",
      sourceId: "source-1",
      startLine: 4,
      versionId: "version-2",
    },
    text: "Synthetic timetable note",
  },
];

const inboxData = (state: string) => ({
  items: [{ eventKey, opaqueRef, state }],
  optedOut: false,
});
const panels = (page: Page) => ({
  inbox: page.getByRole("region", { name: "Reminder inbox" }),
  knowledge: page.getByRole("region", { name: "Personal knowledge" }),
});
const expectNoOverflow = async (page: Page) => {
  const fits = await page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth
  );
  expect(fits).toBe(true);
};

for (const viewport of [
  { height: 844, width: 390 },
  { height: 900, width: 1440 },
]) {
  test.describe(`${viewport.width}×${viewport.height}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize(viewport);
    });

    test("acknowledges reminders and shows versioned stale knowledge hits without overflow", async ({
      console,
      page,
    }, testInfo) => {
      let state = "queued";
      await page.route(inboxPath, (route) =>
        route.fulfill({ json: inboxData(state) })
      );
      await Promise.all(
        Object.entries({ read: "read", receipt: "received" }).map(
          ([action, nextState]) =>
            page.route(`${inboxPath}/${eventKey}/${action}`, (route) => {
              expect(route.request().method()).toBe("POST");
              state = nextState;
              return route.fulfill({ json: { eventKey, opaqueRef, state } });
            })
        )
      );
      await page.route(statusPath, (route) =>
        route.fulfill({ json: { ...status, optedOut: false } })
      );
      await page.route(searchPath, (route) => {
        expect(route.request().method()).toBe("POST");
        expect(route.request().postDataJSON()).toEqual({ query });
        return route.fulfill({ json: { ...status, hits, status: "stale" } });
      });

      await page.goto(`${console.url}/personal`);
      const { inbox, knowledge } = panels(page);
      await expect(inbox.getByText(opaqueRef, { exact: true })).toBeVisible();
      await expect(inbox.getByText(eventKey, { exact: true })).toBeVisible();
      await expect(inbox.getByText("queued", { exact: true })).toBeVisible();
      await expect(knowledge.getByText("fresh", { exact: true })).toBeVisible();
      await expect(
        knowledge.getByText(`Last verified sync: ${status.lastVerifiedSyncAt}`)
      ).toBeVisible();
      await expect(knowledge.getByText("Lag: 42 ms")).toBeVisible();
      await expectNoOverflow(page);

      const receipt = inbox.getByRole("button", { name: "Confirm receipt" });
      const read = inbox.getByRole("button", { name: "Mark read" });
      await receipt.click();
      await expect(inbox.getByText("received", { exact: true })).toBeVisible();
      await expect(receipt).toHaveCount(0);
      await read.click();
      await expect(inbox.getByText("read", { exact: true })).toBeVisible();
      await expect(receipt).toHaveCount(0);
      await expect(read).toHaveCount(0);

      await knowledge
        .getByRole("textbox", { name: "Search personal notes" })
        .fill(query);
      await knowledge.getByRole("button", { name: "Search notes" }).click();
      await expect(knowledge.getByText(hits[0].text)).toBeVisible();
      await expect(
        knowledge.getByText(
          "Source source-1 · record record-1 · version version-2 · revision rev-3 · lines 4–7"
        )
      ).toBeVisible();
      await expect(knowledge.getByText("stale", { exact: true })).toBeVisible();
      await expect(
        knowledge
          .getByRole("status")
          .filter({ hasText: "The last indexed snapshot may be out of date." })
      ).toHaveAttribute("data-status", "warn");
      await expectNoOverflow(page);
      await page.locator("#main").screenshot({
        path: testInfo.outputPath("personal-read-stale.png"),
      });
    });

    test("shows loading, recovers from 500s and retries without a reload", async ({
      console,
      page,
    }) => {
      const inboxResponse = Promise.withResolvers<null>();
      const searchResponse = Promise.withResolvers<null>();
      let inboxAttempts = 0;
      let searchAttempts = 0;
      await page.route(inboxPath, async (route) => {
        inboxAttempts += 1;
        if (inboxAttempts === 1) {
          return route.fulfill({ status: 500 });
        }
        await inboxResponse.promise;
        return route.fulfill({ json: inboxData("queued") });
      });
      await page.route(statusPath, (route) =>
        route.fulfill({ json: { ...status, optedOut: false } })
      );
      await page.route(searchPath, async (route) => {
        expect(route.request().postDataJSON()).toEqual({ query });
        searchAttempts += 1;
        if (searchAttempts === 1) {
          return route.fulfill({ status: 500 });
        }
        await searchResponse.promise;
        return route.fulfill({ json: { ...status, hits } });
      });

      // slop: release intercepted browser requests even if an assertion fails.
      try {
        await page.goto(`${console.url}/personal`);
        const { inbox, knowledge } = panels(page);
        const refresh = inbox.getByRole("button", { name: "Refresh inbox" });
        const search = knowledge.getByRole("button", { name: "Search notes" });
        await expect(inbox.getByRole("alert")).toContainText(
          "Could not load Reminder inbox."
        );
        await refresh.click();
        await expect.poll(() => inboxAttempts).toBe(2);
        await expect(inbox.getByRole("status")).toHaveText("Loading…");
        await expect(refresh).toBeDisabled();
        inboxResponse.resolve(null);
        await expect(inbox.getByText(eventKey, { exact: true })).toBeVisible();
        await expect(refresh).toBeEnabled();

        await knowledge
          .getByRole("textbox", { name: "Search personal notes" })
          .fill(query);
        await search.click();
        await expect(knowledge.getByRole("alert")).toContainText(
          "Could not load Personal knowledge."
        );
        await search.click();
        await expect.poll(() => searchAttempts).toBe(2);
        await expect(knowledge.getByRole("status")).toHaveText("Loading…");
        await expect(search).toBeDisabled();
        searchResponse.resolve(null);
        await expect(knowledge.getByText(hits[0].text)).toBeVisible();
        await expect(search).toBeEnabled();
      } finally {
        inboxResponse.resolve(null);
        searchResponse.resolve(null);
      }
    });

    for (const failure of ["status", "search"] as const) {
      test(`recovers polling after a ${failure} 500`, ({ console, page }) =>
        verifyKnowledgePollingRecovery(page, console.url, failure));
    }

    test("revalidates freshness while keeping search hits", async ({
      console,
      page,
    }) => {
      await page.clock.install();
      let reading = { ...status, lagMs: 0 };
      let statusCode = 200;
      await page.route(statusPath, (route) =>
        route.fulfill({
          json: { ...reading, optedOut: false },
          status: statusCode,
        })
      );
      await page.route(searchPath, (route) =>
        route.fulfill({ json: { ...reading, hits } })
      );
      await page.goto(`${console.url}/personal`);
      const { knowledge } = panels(page);
      await expect(knowledge.getByText("fresh", { exact: true })).toBeVisible();
      await knowledge
        .getByRole("textbox", { name: "Search personal notes" })
        .fill(query);
      await knowledge.getByRole("button", { name: "Search notes" }).click();
      await expect(knowledge.getByText(hits[0].text)).toBeVisible();
      await expect(knowledge.getByText("Lag: 0 ms")).toBeVisible();
      reading = { ...reading, lagMs: 60_000, status: "stale" };
      await page.clock.fastForward(60_000);
      await expect(knowledge.getByText("stale", { exact: true })).toBeVisible();
      await expect(knowledge.getByText("Lag: 60000 ms")).toBeVisible();
      await expect(knowledge.getByText(hits[0].text)).toBeVisible();

      statusCode = 500;
      await page.clock.fastForward(30_000);
      await expect(
        knowledge.getByText("unavailable", { exact: true })
      ).toBeVisible();
      await expect(knowledge.getByText("Lag: Unknown")).toBeVisible();
      await expect(knowledge.getByText(hits[0].text)).toHaveCount(0);

      statusCode = 200;
      reading = {
        lagMs: 0,
        lastVerifiedSyncAt: "2027-01-01T12:01:30.000Z",
        status: "empty",
      };
      await page.clock.fastForward(30_000);
      await expect(knowledge.getByText("No notes are indexed")).toBeVisible();
      await expect(
        knowledge.getByText(`Last verified sync: ${reading.lastVerifiedSyncAt}`)
      ).toBeVisible();

      statusCode = 403;
      await page.clock.fastForward(30_000);
      await expect(
        knowledge.getByText(
          "Only the Console owner can access Personal knowledge."
        )
      ).toBeVisible();
      await expect(
        knowledge.getByRole("textbox", { name: "Search personal notes" })
      ).toHaveCount(0);
    });

    test("hides private content and the search form on owner denial", async ({
      console,
      page,
    }) => {
      await Promise.all(
        [inboxPath, statusPath].map((path) =>
          page.route(path, (route) => route.fulfill({ status: 403 }))
        )
      );
      await page.goto(`${console.url}/personal`);
      const { inbox, knowledge } = panels(page);
      await expect(
        inbox.getByText("Only the Console owner can access Reminder inbox.")
      ).toBeVisible();
      await expect(
        knowledge.getByText(
          "Only the Console owner can access Personal knowledge."
        )
      ).toBeVisible();
      await expect(
        inbox.getByRole("button", { name: "Confirm receipt" })
      ).toHaveCount(0);
      await expect(
        inbox.getByRole("button", { name: "Mark read" })
      ).toHaveCount(0);
      await expect(
        knowledge.getByRole("textbox", { name: "Search personal notes" })
      ).toHaveCount(0);
      await expect(
        knowledge.getByRole("button", { name: "Search notes" })
      ).toHaveCount(0);
    });
  });
}
