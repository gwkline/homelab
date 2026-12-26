import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

const fixture = {
  endedAt: "2026-12-22T10:09:00Z",
  id: "fixture-network-check",
  prompt: "Review the network inventory for unreachable services.",
  source: "api_server",
  startedAt: "2026-12-22T10:07:00Z",
  status: "completed",
  summary: "Checked 18 services. All reported endpoints were reachable.",
  task: "Review network availability",
};

const deployerStatus = {
  app: null,
  queuePending: null,
  rollback: null,
  schedule: null,
};

test("uses the local Hermes fixture without a tailnet identity", async ({
  console,
  page,
}) => {
  await page.setExtraHTTPHeaders({});
  await page.goto(`${console.url}/hermes`);
  await expect(page.getByRole("heading", { name: "Apps" })).toBeVisible();
  await expect(page.getByText("Check database backup freshness")).toBeVisible();
  await page
    .getByRole("textbox", { name: "Task prompt" })
    .fill("Local fixture task");
  await page.getByRole("button", { name: "Review task" }).click();
  await page
    .getByRole("dialog", { name: "Start task" })
    .getByRole("button", { name: "Start task" })
    .click();
  await expect(
    page.getByText("Local fixture task", { exact: true })
  ).toBeVisible();
});

test("lists Hermes runs and confirms new and repeated tasks", async ({
  console,
  page,
}) => {
  const submissions: unknown[] = [];
  await page.route(/\/rpc\/actions\/?$/u, async (route) => {
    const requests = route.request().postDataJSON();
    await route.fulfill({
      json: (Array.isArray(requests) ? requests : [requests]).map((request) => {
        if (request.tag === "GetDeployerStatus") {
          return {
            _tag: "Exit",
            exit: { _tag: "Success", value: deployerStatus },
            requestId: request.id,
          };
        }
        if (request.tag === "StartHermesTask") {
          submissions.push(request.payload);
        }
        return {
          _tag: "Exit",
          exit: {
            _tag: "Success",
            value: request.tag === "ListHermesRuns" ? [fixture] : "run-fixture",
          },
          requestId: request.id,
        };
      }),
    });
  });
  await page.goto(`${console.url}/workloads`);
  const toolbarAction = page.getByRole("button", { name: "Run Hermes task" });
  const row = page
    .getByRole("list", { exact: true, name: "Apps" })
    .getByRole("listitem")
    .filter({ has: page.getByRole("link", { exact: true, name: "Hermes" }) });
  await expect(toolbarAction).toHaveAttribute("aria-expanded", "false");
  await row.getByRole("button", { name: "Run task" }).click();
  await expect(page.locator("#apps-hermes-panel")).toBeFocused();
  await expect(
    page.getByRole("heading", { exact: true, name: "Hermes" })
  ).toBeVisible();
  await expect(page.getByText("Review network availability")).toBeVisible();
  await expect(
    page.getByText("Checked 18 services.", { exact: false })
  ).toBeVisible();
  const prompt = page.getByRole("textbox", { name: "Task prompt" });
  await expect(
    page.getByRole("button", { name: "Review task" })
  ).toBeDisabled();
  await prompt.fill("Summarize workloads by namespace.");
  await toolbarAction.click();
  await expect(prompt).toBeHidden();
  await toolbarAction.click();
  await expect(prompt).toHaveValue("Summarize workloads by namespace.");
  await expect(page).toHaveURL(/\/workloads$/u);
  await page.getByRole("button", { name: "Review task" }).click();
  const start = page.getByRole("dialog", { name: "Start task" });
  await expect(
    start.getByText("Summarize workloads by namespace.")
  ).toBeVisible();
  expect(submissions).toHaveLength(0);
  await start.getByRole("button", { name: "Start task" }).click();
  await expect(
    page.getByText("Hermes accepted the task.", { exact: false })
  ).toBeVisible();
  await expect(prompt).toHaveValue("");
  await page.getByRole("button", { name: "Re-run task" }).first().click();
  const rerun = page.getByRole("dialog", { name: "Re-run task" });
  await expect(
    rerun.getByText("Review the network inventory for unreachable services.")
  ).toBeVisible();
  await rerun.getByRole("button", { name: "Cancel" }).click();
  await expect(rerun).toHaveCount(0);
  expect(submissions).toHaveLength(1);
  await page.getByRole("button", { name: "Re-run task" }).first().click();
  await rerun.getByRole("button", { name: "Re-run task" }).click();
  await expect
    .poll(() => submissions)
    .toEqual([
      {
        confirmation: true,
        task: { _tag: "New", prompt: "Summarize workloads by namespace." },
      },
      {
        confirmation: true,
        task: {
          _tag: "Rerun",
          id: "fixture-network-check",
          prompt: "Review the network inventory for unreachable services.",
        },
      },
    ]);
});

test("keeps the prompt editable when run history is unavailable", async ({
  console,
  page,
}) => {
  let rejectStart = true;
  await page.route(/\/rpc\/actions\/?$/u, async (route) => {
    const requests = route.request().postDataJSON();
    await route.fulfill({
      json: (Array.isArray(requests) ? requests : [requests]).map(
        (request) => ({
          _tag: "Exit",
          exit:
            request.tag === "StartHermesTask" && !rejectStart
              ? { _tag: "Success", value: "run-fixture" }
              : {
                  _tag: "Failure",
                  cause: [
                    {
                      _tag: "Fail",
                      error: { _tag: "ActionError", code: "unavailable" },
                    },
                  ],
                },
          requestId: request.id,
        })
      ),
    });
  });
  await page.goto(`${console.url}/hermes`);
  await expect(
    page.getByText("Recent runs are unavailable.", { exact: false })
  ).toBeVisible();
  const prompt = page.getByRole("textbox", { name: "Task prompt" });
  await prompt.pressSequentially("Check backups");
  await prompt.press("Enter");
  await prompt.pressSequentially("Report their age");
  const draft = "Check backups\nReport their age";
  await expect(prompt).toHaveValue(draft);

  const review = page.getByRole("button", { name: "Review task" });
  const start = page.getByRole("dialog", { name: "Start task" });
  await review.click();
  await start.getByRole("button", { name: "Start task" }).click();
  await expect(
    page.getByText("Hermes is unavailable.", { exact: false })
  ).toBeVisible();
  await expect(prompt).toHaveValue(draft);

  rejectStart = false;
  await review.click();
  await start.getByRole("button", { name: "Start task" }).click();
  await expect(
    page.getByText("Hermes accepted the task.", { exact: false })
  ).toBeVisible();
  await expect(prompt).toHaveValue("");
});

test("explains operator access without treating it as an outage", async ({
  console,
  page,
}) => {
  await page.route(/\/rpc\/actions\/?$/u, async (route) => {
    const requests = route.request().postDataJSON();
    await route.fulfill({
      json: (Array.isArray(requests) ? requests : [requests]).map(
        (request) => ({
          _tag: "Exit",
          exit: {
            _tag: "Failure",
            cause: [
              {
                _tag: "Fail",
                error: { _tag: "ActionError", code: "forbidden" },
              },
            ],
          },
          requestId: request.id,
        })
      ),
    });
  });
  await page.goto(`${console.url}/hermes`);
  await expect(
    page.getByText("Only Console operators can start tasks or see recent runs.")
  ).toBeVisible();
  const prompt = page.getByRole("textbox", { name: "Task prompt" });
  await prompt.fill("Check backups");
  await expect(
    page.getByRole("button", { name: "Review task" })
  ).toBeDisabled();
});
