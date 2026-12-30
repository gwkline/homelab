import { expect } from "playwright/test";
import type { Page } from "playwright/test";

import { test } from "../parity/harness.ts";

const revision = "a".repeat(40);
const previous = { at: "2026-12-21T00:00:00Z", revision: "b".repeat(40) };
const syncedAt = "2026-12-22T00:00:00Z";
const schedule = {
  name: "deployer",
  namespace: "agents",
  uid: "fixture-deployer",
};
const target = {
  name: "knowledge-embedder",
  namespace: "agents",
  uid: "fake-deployment-knowledge-embedder",
};
const title = "Roll back app";

interface RollbackState {
  message: string;
  revision: string;
  state: "applied" | "failed" | "pending";
}
interface FixtureAction {
  _tag: string;
  previous: typeof previous;
  target: typeof target;
}

const installFixture = async (page: Page) => {
  const actions: FixtureAction[] = [];
  const audit: unknown[] = [];
  let paused = false;
  let state: RollbackState | null = null;
  await page.route(/\/rpc\/actions\/?$/u, async (route) => {
    const requests = route.request().postDataJSON();
    await route.fulfill({
      json: (Array.isArray(requests) ? requests : [requests]).map((request) => {
        let value: unknown;
        if (request.tag === "GetDeployerStatus") {
          value = {
            app: request.payload.app
              ? {
                  previous: state?.state === "applied" ? null : previous,
                  revision:
                    state?.state === "applied" ? previous.revision : revision,
                  syncedAt,
                  uid: target.uid,
                }
              : null,
            queuePending: state?.state === "pending",
            rollback: state,
            schedule: { active: false, paused, target: schedule },
          };
        } else if (request.tag === "CanExecuteActions") {
          value = true;
        } else if (request.tag === "ListActionAudit") {
          value = audit;
        } else if (request.tag === "ExecuteAction") {
          const action: FixtureAction = request.payload;
          actions.push(action);
          if (
            action._tag === "PauseDeployer" ||
            action._tag === "ResumeDeployer"
          ) {
            paused = action._tag === "PauseDeployer";
          }
          if (action._tag === "RollbackApp") {
            state = {
              message: "Waiting for the deployer.",
              revision: previous.revision,
              state: "pending",
            };
          }
          value = {
            action: action._tag,
            actor: "fixture-operator",
            at: syncedAt,
            id: `fixture-${actions.length}`,
            phase: "succeeded",
            ...(action._tag === "RollbackApp"
              ? { revision: action.previous.revision }
              : {}),
            target: action.target,
          };
          audit.unshift(value);
        }
        return {
          _tag: "Exit",
          exit: { _tag: "Success", value },
          requestId: request.id,
        };
      }),
    });
  });
  return {
    actions,
    setOutcome: (next: RollbackState) => {
      state = next;
    },
  };
};

for (const outcome of ["applied", "failed"] as const) {
  test(`deployer controls show an audited ${outcome} rollback`, async ({
    console,
    page,
  }, info) => {
    await page.setViewportSize(
      outcome === "applied"
        ? { height: 900, width: 1280 }
        : { height: 844, width: 390 }
    );
    await page.emulateMedia({
      colorScheme: outcome === "applied" ? "light" : "dark",
    });
    const screenshot = (name: string) =>
      outcome === "applied"
        ? page.screenshot({
            animations: "disabled",
            path: info.outputPath(`${name}.png`),
          })
        : undefined;
    const { actions, setOutcome } = await installFixture(page);
    await page.goto(`${console.url}/workloads`);
    await expect(
      page.getByText("Scheduled · No sync in progress")
    ).toBeVisible();
    await page.getByRole("button", { name: "Pause deployer" }).click();
    const pause = page.getByRole("dialog", { name: "Pause deployer" });
    await expect(pause).toBeVisible();
    expect(actions).toHaveLength(0);
    await screenshot("pause-confirmation");
    await pause.getByRole("button", { name: "Pause deployer" }).click();
    await expect(page.getByText("Paused · No sync in progress")).toBeVisible();
    await page
      .getByRole("link", { exact: true, name: "Knowledge Embedder" })
      .click();
    await expect(page.getByText(revision, { exact: true })).toBeVisible();
    await expect(page.locator(`time[datetime="${syncedAt}"]`)).toBeVisible();
    await screenshot("app-status");
    await page.getByRole("button", { name: title }).click();
    const rollback = page.getByRole("dialog", { name: title });
    const submit = rollback.getByRole("button", { name: title });
    await expect(rollback).toContainText(previous.revision);
    await expect(rollback).toContainText(
      "when the deployer is paused and no sync is running"
    );
    await expect(submit).toBeDisabled();
    await rollback.getByRole("textbox").fill(target.name);
    await expect(submit).toBeEnabled();
    await screenshot("rollback-confirmation");
    await submit.click();
    await expect(page.getByText(/Rollback pending/u)).toBeVisible();
    expect(actions.at(-1)).toEqual({
      _tag: "RollbackApp",
      confirmation: target.name,
      kind: "Deployment",
      previous,
      target,
    });
    await screenshot("rollback-pending");
    setOutcome({
      message: "Deployer outcome from fixture.",
      revision: previous.revision,
      state: outcome,
    });
    await page.reload();
    await expect(
      page.getByText(`Rollback ${outcome}`, { exact: false })
    ).toBeVisible();
    if (outcome === "failed") {
      return;
    }
    await screenshot("rollback-applied");
    await page.goto(`${console.url}/events`);
    const auditEntry = page
      .getByRole("listitem")
      .filter({ hasText: "fixture-operator · Roll back app" });
    await expect(auditEntry).toContainText(previous.revision);
    await expect(auditEntry).toBeInViewport();
    await screenshot("audit-entry");
    await page.goto(`${console.url}/workloads`);
    await page.getByRole("button", { name: "Resume deployer" }).click();
    const resume = page.getByRole("dialog", { name: "Resume deployer" });
    await expect(resume).toContainText("may replace a rolled-back revision");
    await screenshot("resume-confirmation");
    await resume.getByRole("button", { name: "Resume deployer" }).click();
    await expect(
      page.getByText("Scheduled · No sync in progress")
    ).toBeVisible();
  });
}
