import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("Ask grounds fixture answers and opens the existing confirmation without executing", async ({
  console,
  page,
}) => {
  const actions: unknown[] = [];
  await page.route(/\/rpc\/actions\/?$/u, async (route) => {
    const requests = route.request().postDataJSON();
    await route.fulfill({
      json: (Array.isArray(requests) ? requests : [requests]).map((request) => {
        if (request.tag === "ExecuteAction") {
          actions.push(request.payload);
        }
        return {
          _tag: "Exit",
          exit: { _tag: "Success", value: request.tag === "CanExecuteActions" },
          requestId: request.id,
        };
      }),
    });
  });
  await page.goto(console.url);
  await page
    .getByRole("link", { exact: true, name: "Ask the homelab" })
    .click();
  await expect(
    page.getByRole("heading", { name: "Ask the homelab" })
  ).toBeVisible();
  const input = page.getByRole("textbox", { name: "Your question" });
  const question = "What do the logs say and what can I do about crashy?";
  await input.fill(question);
  await input.press("Enter");
  await expect(page.getByRole("log")).toContainText(
    "Here’s what Console found"
  );
  const timestampedLog =
    /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z · WARN query timed out; retrying in 2s/u;
  await expect(page.getByRole("log")).toContainText(timestampedLog);
  await page.getByText(/Sources \(\d+\) and coverage/u).click();
  await expect(
    page.getByRole("link", { name: "Knowledge search integration" })
  ).toBeVisible();
  await expect(
    page.getByRole("link", { exact: true, name: "Machine usage" })
  ).toBeVisible();
  const logLink = page.getByRole("link", {
    name: "Logs: agents/knowledge-retrieval",
  });
  await expect(logLink).toBeVisible();
  await expect(
    page.getByRole("listitem").filter({ has: logLink })
  ).toContainText(timestampedLog);
  await page.getByRole("button", { exact: true, name: "Delete pod" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("sandbox/crashy");
  await expect(
    dialog.getByRole("button", { name: "Delete pod" })
  ).toBeDisabled();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(actions).toEqual([]);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(
    question
  );
  await expect(page).toHaveURL(`${console.url}/ask`);
  await page.reload();
  await expect(input).toHaveValue("");
  await expect(page.getByText(question, { exact: true })).toHaveCount(0);
});
