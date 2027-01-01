import { expect } from "playwright/test";
import type { Page } from "playwright/test";

export const verifyKnowledgePollingRecovery = async (
  page: Page,
  url: string,
  failure: "search" | "status"
) => {
  await page.clock.install();
  let statusReads = 0;
  let searches = 0;
  let stopPolling = false;
  const optedOut = failure === "search";
  const query = "synthetic timetable";

  await page.route("**/api/personal/knowledge/status", (route) => {
    statusReads += 1;
    if (statusReads === 1 && failure === "status") {
      return route.fulfill({ status: 500 });
    }
    if (stopPolling && !optedOut) {
      return route.fulfill({ status: 403 });
    }
    return route.fulfill({
      json: {
        lagMs: 42,
        lastVerifiedSyncAt: "2027-01-01T12:00:00.000Z",
        optedOut: stopPolling,
        status: "fresh",
      },
    });
  });
  await page.route("**/api/personal/knowledge/search", (route) => {
    searches += 1;
    expect(route.request().postDataJSON()).toEqual({ query });
    return route.fulfill({ status: 500 });
  });

  await page.goto(`${url}/personal`);
  const knowledge = page.getByRole("region", { name: "Personal knowledge" });
  const fresh = knowledge.getByText("fresh", { exact: true });
  const input = knowledge.getByRole("textbox", {
    name: "Search personal notes",
  });
  const search = knowledge.getByRole("button", { name: "Search notes" });
  if (failure === "search") {
    await expect(fresh).toBeVisible();
    await input.fill(query);
    await search.click();
  }
  await expect(knowledge.getByRole("alert")).toContainText(
    "Could not load Personal knowledge."
  );
  expect(statusReads).toBe(1);
  await page.clock.fastForward(30_000);
  await expect.poll(() => statusReads).toBe(2);
  await expect(fresh).toBeVisible();
  await expect(knowledge.getByText("Lag: 42 ms")).toBeVisible();
  await expect(knowledge.getByRole("alert")).toHaveCount(0);
  if (failure === "search") {
    await expect(input).toHaveValue(query);
    await expect(search).toBeEnabled();
  }
  expect(searches).toBe(failure === "search" ? 1 : 0);

  stopPolling = true;
  await page.clock.fastForward(30_000);
  await expect(
    knowledge.getByText(
      optedOut
        ? "Personal knowledge is disabled."
        : "Only the Console owner can access Personal knowledge."
    )
  ).toBeVisible();
  await expect(input).toHaveCount(0);
  expect(statusReads).toBe(3);
  await page.clock.runFor(60_000);
  expect(statusReads).toBe(3);
};
