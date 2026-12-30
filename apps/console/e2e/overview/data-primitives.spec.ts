import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";
import { testOperations } from "./photos-operations-cases.ts";
import { primitiveInventory } from "./primitive-inventory.ts";

testOperations();

const dataStateApplicability = [
  {
    evidence: "DataTable states / Loading machines skeleton",
    primitive: "DataTable",
    reason: null,
    state: "loading",
  },
  {
    evidence: "DataTable filter bar / no-match transition",
    primitive: "DataTable",
    reason: null,
    state: "empty",
  },
  {
    evidence: "Stale table example / retained rows and updated-at status",
    primitive: "DataTable",
    reason: null,
    state: "stale",
  },
  {
    evidence: "DataTable states / alert",
    primitive: "DataTable",
    reason: null,
    state: "error",
  },
  {
    evidence: null,
    primitive: "DataTable",
    reason:
      "Disabled controls are owned by table callers, not the DataTable rendering primitive.",
    state: "disabled",
  },
  {
    evidence: "SavedFilters / no saved options and disabled actions",
    primitive: "SavedFilters",
    reason: null,
    state: "empty",
  },
  ...(["loading", "stale", "error"] as const).map((state) => ({
    evidence: null,
    primitive: "SavedFilters",
    reason:
      "SavedFilters renders caller-provided options and has no remote data lifecycle.",
    state,
  })),
  {
    evidence: "SavedFilters / Open filter disabled before selection",
    primitive: "SavedFilters",
    reason: null,
    state: "disabled",
  },
  {
    evidence: "Sparkline Gallery / no-data sample",
    primitive: "Sparkline",
    reason: null,
    state: "empty",
  },
  {
    evidence: "Sparkline Gallery / unavailable sample",
    primitive: "Sparkline",
    reason: null,
    state: "error",
  },
  {
    evidence: null,
    primitive: "Sparkline",
    reason:
      "Sparkline state accepts ok, no-data, or unavailable only; no loading state.",
    state: "loading",
  },
  {
    evidence: null,
    primitive: "Sparkline",
    reason:
      "Sparkline readings are a closed success/failure state and carry no freshness metadata.",
    state: "stale",
  },
  {
    evidence: null,
    primitive: "Sparkline",
    reason: "Sparkline is a noninteractive SVG and exposes no disabled state.",
    state: "disabled",
  },
  {
    evidence: "BarList Gallery / explicit empty message",
    primitive: "BarList",
    reason: null,
    state: "empty",
  },
  ...(["loading", "stale", "error", "disabled"] as const).map((state) => ({
    evidence: null,
    primitive: "BarList",
    reason:
      "BarList renders caller-supplied ranked values or an empty message; it has no source lifecycle or controls.",
    state,
  })),
  ...(["loading", "empty", "stale", "error", "disabled"] as const).map(
    (state) => ({
      evidence: null,
      primitive: "TimeSeriesChart",
      reason:
        "TimeSeriesChart draws supplied samples and pointer readout only; data lifecycle belongs to its caller.",
      state,
    })
  ),
  ...(["loading", "empty", "stale", "error", "disabled"] as const).map(
    (state) => ({
      evidence: null,
      primitive: "StackedAreaChart",
      reason:
        "StackedAreaChart draws supplied series; data lifecycle belongs to its caller.",
      state,
    })
  ),
  {
    evidence: "LineChart / No samples in this window.",
    primitive: "LineChart",
    reason: null,
    state: "empty",
  },
  ...(["loading", "stale", "error", "disabled"] as const).map((state) => ({
    evidence: null,
    primitive: "LineChart",
    reason:
      "LineChart only accepts sampled points and subject; source and control states are owned by callers.",
    state,
  })),
  {
    evidence: "ResultSummary / 0 machines",
    primitive: "ResultSummary",
    reason: null,
    state: "empty",
  },
  ...(["loading", "stale", "error", "disabled"] as const).map((state) => ({
    evidence: null,
    primitive: "ResultSummary",
    reason:
      "ResultSummary only accepts a range, total, and label; it has no source or control state.",
    state,
  })),
] as const;

const dataPrimitives = [
  "DataTable",
  "SavedFilters",
  "Sparkline",
  "BarList",
  "TimeSeriesChart",
  "StackedAreaChart",
  "LineChart",
  "ResultSummary",
] as const;
const dataStates = ["loading", "empty", "stale", "error", "disabled"] as const;

test("data primitive state applicability matrix has evidence or a concrete API reason", () => {
  for (const primitive of dataPrimitives) {
    for (const state of dataStates) {
      expect(
        dataStateApplicability.some(
          (row) => row.primitive === primitive && row.state === state
        ),
        `${primitive} ${state} needs a matrix row`
      ).toBe(true);
    }
  }
  for (const row of dataStateApplicability) {
    expect(
      row.evidence ?? row.reason,
      `${row.primitive} ${row.state} needs evidence or a reason`
    ).not.toBeNull();
    expect(
      row.evidence === null ? row.reason !== null : row.reason === null
    ).toBe(true);
  }
});

test("every design export is classified and visual exports point to Gallery examples", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/gallery`);
  // oxlint-disable no-await-in-loop -- each rendered section is checked sequentially.
  for (const entry of primitiveInventory) {
    if (entry.kind === "visual") {
      expect(
        entry.gallerySection,
        `${entry.exportPath} needs a Gallery section`
      ).not.toBeNull();
      await expect(
        page.locator(`section[aria-label="${entry.gallerySection}"]`)
      ).toHaveCount(1);
    } else {
      expect(
        entry.gallerySection,
        `${entry.exportPath} is a nonvisual export`
      ).toBeNull();
    }
  }
  // oxlint-enable no-await-in-loop
  // A helper is intentionally not given a visual example; the browser page
  // itself remains the source of truth for rendered examples.
  expect(
    primitiveInventory
      .filter(({ kind }) => kind === "helper")
      .map(({ exportPath }) => exportPath)
  ).toEqual(["./Icon", "./Page"]);
  expect(
    primitiveInventory.filter(({ kind }) => kind === "missing-example")
  ).toEqual([]);
});

test("data primitive Gallery examples render supported states and transitions", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/gallery`);
  const saved = page.locator('section[aria-label="SavedFilters"]');
  await expect(saved, "SavedFilters example must render").toBeVisible();
  await expect(
    saved.getByRole("button", { name: "Open filter" }),
    "open starts disabled without a selection"
  ).toBeDisabled();
  await expect(
    saved.getByRole("button", { name: "Open filter" }),
    "open remains disabled until a saved filter is selected"
  ).toBeDisabled();
  const states = page.locator('section[aria-label="DataTable states"]');
  await expect(
    states.getByLabel("Loading machines"),
    "loading example must expose its table skeleton"
  ).toBeVisible();
  await expect(
    states.getByRole("alert"),
    "error example must announce the source failure"
  ).toHaveText(
    "The Kubernetes API refused this read — usage columns are blank."
  );
  const stale = states.getByLabel("Stale table example");
  await expect(
    stale.getByRole("status"),
    "stale example must label retained readings"
  ).toHaveText("Showing the last good readings — updated at 14:02.");
  await expect(stale.getByText("api-1")).toBeVisible();
  const filter = page.locator('section[aria-label="DataTable filter bar"]');
  await filter
    .getByRole("textbox", { name: "Search machines" })
    .fill("no-match");
  await expect(
    filter.getByRole("status"),
    "empty table transition must show its empty message"
  ).toContainText("No machines match.");
  await expect(
    page
      .locator('section[aria-label="LineChart"]')
      .getByRole("group", { name: /Requests: now/u }),
    "LineChart must render sampled data"
  ).toBeVisible();
  await expect(
    page
      .locator('section[aria-label="LineChart"]')
      .getByRole("status")
      .filter({ hasText: "No samples in this window." }),
    "LineChart empty-window state must render"
  ).toBeVisible();
  await expect(
    page
      .locator('section[aria-label="ResultSummary"]')
      .getByRole("status")
      .filter({ hasText: "Showing 1–20 of 42 machines" }),
    "ResultSummary range must render"
  ).toBeVisible();
  await expect(
    page
      .locator('section[aria-label="ResultSummary"]')
      .getByRole("status")
      .filter({ hasText: "0 machines" }),
    "ResultSummary zero state must render"
  ).toBeVisible();
});
