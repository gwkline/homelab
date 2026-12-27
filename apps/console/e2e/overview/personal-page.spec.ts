import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

const memoryNotice =
  "Nonpersistent preview: items live only in server memory and are cleared on restart.";
const fileNotice =
  "Isolated local file: items persist only in the configured personal store file.";
const timestamp = "2027-01-01T12:00:00.000Z";
const item = {
  counterparty: "Synthetic teammate",
  createdAt: timestamp,
  dueDate: "2027-01-31",
  id: "synthetic-id",
  kind: "deadline",
  note: "Synthetic review note",
  reviewedAt: null,
  sourceScope: "manual",
  status: "open",
  title: "Synthetic deadline",
  updatedAt: timestamp,
};
const desk = {
  asOf: timestamp,
  lastUpdatedAt: timestamp,
  lifetime: "ephemeral-memory",
  lifetimeNotice: memoryNotice,
  staleAfterHours: 168,
};

test("manual desk loads, adds, filters, changes status, and marks reviewed", async ({
  console,
  page,
}, testInfo) => {
  let saved: object | null = null;
  await page.route("**/api/personal/desk", (route) =>
    route.fulfill({
      json: {
        ...desk,
        items: saved === null ? [] : [saved],
        lastUpdatedAt: saved === null ? null : timestamp,
        state: saved === null ? "blank" : "ready",
      },
    })
  );
  await page.route("**/api/personal/items", (route) => {
    const draft = route.request().postDataJSON();
    if (draft.title === "") {
      return route.fulfill({
        json: { reason: "The personal item is invalid.", state: "invalid" },
        status: 400,
      });
    }
    expect(draft).toEqual({
      counterparty: item.counterparty,
      dueDate: item.dueDate,
      kind: item.kind,
      note: item.note,
      sourceScope: "manual",
      status: item.status,
      title: item.title,
    });
    saved = item;
    return route.fulfill({ json: item, status: 201 });
  });
  await page.route("**/api/personal/items/synthetic-id", (route) => {
    expect(route.request().method()).toBe("PATCH");
    const update = route.request().postDataJSON();
    expect(update).toEqual(
      update.reviewedAt === undefined
        ? { status: "done" }
        : { reviewedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/u) }
    );
    saved = { ...saved, ...update };
    return route.fulfill({ json: saved });
  });

  await page.setViewportSize({ height: 900, width: 1280 });
  await page.goto(console.url);
  await page.getByRole("link", { exact: true, name: "Personal" }).click();
  const main = page.locator("#main");
  await expect(main.getByText("No personal items yet")).toBeVisible();
  await expect(main.getByText("Manual desk · no external feeds")).toBeVisible();
  await expect(main.getByText(memoryNotice)).toBeVisible();
  await main.getByRole("button", { name: "Add item" }).click();
  await expect(main.getByRole("alert")).toContainText(
    "The personal item is invalid."
  );

  await main.getByRole("combobox", { exact: true, name: "Kind" }).click();
  await page.getByRole("option", { exact: true, name: "Deadline" }).click();
  await main.getByRole("textbox", { name: "Title" }).fill(item.title);
  await main
    .getByRole("textbox", { name: "Due date (YYYY-MM-DD)" })
    .fill(item.dueDate);
  await main
    .getByRole("textbox", { name: "Counterparty (optional)" })
    .fill(item.counterparty);
  await main.getByRole("textbox", { name: "Note (optional)" }).fill(item.note);
  await main.getByRole("button", { name: "Add item" }).click();
  await expect(main.getByRole("heading", { name: item.title })).toBeVisible();
  await expect(main.getByText(`Due ${item.dueDate}`)).toBeVisible();
  await expect(main.getByText(item.note)).toBeVisible();
  await expect(
    main.getByText(`Counterparty: ${item.counterparty}`)
  ).toBeVisible();

  await main.getByRole("combobox", { name: "Filter by kind" }).click();
  await page.getByRole("option", { exact: true, name: "Decision" }).click();
  await expect(
    main.getByText("No personal items match these filters")
  ).toBeVisible();
  await main.getByRole("button", { name: "Clear filters" }).click();
  await main.getByRole("combobox", { name: "Filter by status" }).click();
  await page.getByRole("option", { exact: true, name: "Open" }).click();
  await main.getByRole("button", { name: "Set done" }).click();
  await expect(
    main.getByText("No personal items match these filters")
  ).toBeVisible();
  await main.getByRole("button", { name: "Clear filters" }).click();
  await expect(
    main
      .getByRole("listitem")
      .filter({ has: page.getByRole("heading", { name: item.title }) })
      .getByText("Done", { exact: true })
  ).toBeVisible();
  await main.getByRole("button", { name: "Mark reviewed" }).click();
  await expect(main.getByText(/^Reviewed /u)).toBeVisible();
  await main.screenshot({ path: testInfo.outputPath("personal-ready.png") });
});

test("stale, invalid, and unavailable are distinct on a narrow screen", async ({
  console,
  page,
}, testInfo) => {
  let state: "stale" | "invalid" | "unavailable" = "stale";
  await page.route("**/api/personal/desk", (route) => {
    const reason = {
      invalid: "The personal desk store is invalid.",
      stale: undefined,
      unavailable: "Owner access required.",
    };
    const items = state === "stale" ? [item] : [];
    return route.fulfill({
      json:
        state === "unavailable"
          ? { reason: reason[state], state }
          : {
              ...desk,
              items,
              lifetime: "isolated-file",
              lifetimeNotice: fileNotice,
              reason: reason[state],
              state,
            },
      status: { invalid: 422, stale: 200, unavailable: 403 }[state],
    });
  });
  await page.setViewportSize({ height: 820, width: 390 });
  await page.goto(`${console.url}/personal`);
  const main = page.locator("#main");
  await expect(main.getByText(/stale.*Last updated/u)).toBeVisible();
  await expect(main.getByText(fileNotice)).toBeVisible();
  await expect(
    main.getByRole("button", { name: "Mark reviewed" })
  ).toBeEnabled();
  await expect(main.getByRole("button", { name: "Add item" })).toBeEnabled();
  await main.screenshot({
    path: testInfo.outputPath("personal-stale-phone.png"),
  });

  state = "invalid";
  await main.getByRole("button", { name: "Refresh desk" }).click();
  await expect(main.getByRole("alert")).toContainText(
    "The personal desk store is invalid."
  );
  await expect(main.getByText(fileNotice)).toBeVisible();
  await expect(main.getByText("No personal items yet")).toHaveCount(0);
  await expect(main.getByRole("button", { name: "Add item" })).toHaveCount(0);

  state = "unavailable";
  await main.getByRole("button", { name: "Refresh desk" }).click();
  await expect(main.getByRole("alert")).toContainText("Owner access required.");
  await expect(main.getByRole("button", { name: "Add item" })).toHaveCount(0);
  await expect(main.getByRole("heading", { name: item.title })).toHaveCount(0);
});

test("fixture server leaves the real Personal API disabled by default", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/personal`);
  const main = page.locator("#main");
  await expect(main.getByRole("alert")).toContainText(
    "Personal Console is disabled or not configured."
  );
  await expect(main.getByRole("button", { name: "Add item" })).toHaveCount(0);
});
