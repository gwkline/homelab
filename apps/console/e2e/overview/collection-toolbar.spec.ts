import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

for (const [path, query, property] of [
  ["workloads", "state=namespace%3Dsandbox%26sort%3Dage", "Namespace"],
  ["events", "namespace=sandbox", "Namespace"],
  ["jobs", "namespace=sandbox", "Namespace"],
  ["issues", "namespace=sandbox", "Namespace"],
  ["machines", "role=agent&sort=status", "Role"],
  ["namespaces", "phase=Active&sort=name", "Phase"],
  ["pods", "namespace=sandbox&sort=name", "Namespace"],
  ["services", "namespace=agents", "Namespace"],
  ["storage", "node=server&range=6h", "Node"],
] as const) {
  test(`${path} edits active filters in place without opening on reload`, async ({
    console,
    page,
  }) => {
    await page.setViewportSize({ height: 820, width: 390 });
    await page.goto(`${console.url}/${path}?${query}`);
    const edit = page.getByRole("button", {
      name: new RegExp(`^Edit filter ${property} `, "u"),
    });
    await expect(edit).toBeVisible();
    const finder = page.getByRole("searchbox", {
      name: "Find a filter or value",
    });
    await expect(finder).toBeHidden();
    await edit.focus();
    await page.keyboard.press("Enter");
    await expect(finder).toBeVisible();
    await expect(page.locator("[data-filter]:focus")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(finder).toBeHidden();
    await expect(edit).toBeFocused();
    await page.getByRole("button", { name: "Clear filters" }).click();
    await expect(edit).toHaveCount(0);
    if (query.includes("sort")) {
      await expect(page).toHaveURL(/sort/u);
    }
    if (path === "storage") {
      await expect(page).toHaveURL(/range=6h/u);
    }
    await page.reload();
    await expect(page.locator(".collection-toolbar")).toBeVisible();
    await expect(edit).toHaveCount(0);
  });
}

test("edits Needs attention in the filter menu without losing the search or sort", async ({
  console,
  page,
}) => {
  await page.goto(
    `${console.url}/workloads?state=attention%3Donly%26filter%3Dknowledge%26sort%3Dage`
  );
  const edit = page.getByRole("button", {
    name: "Edit filter Status Needs attention",
  });
  await edit.press("Enter");
  const attention = page.getByRole("checkbox", { name: "Needs attention" });
  await expect(attention).toBeFocused();
  await expect(attention).toBeChecked();
  await attention.press("Space");
  await expect(edit).toHaveCount(0);
  await expect(page).not.toHaveURL(/attention/u);
  await expect(page).toHaveURL(/filter%3Dknowledge%26sort%3Dage/u);
  await attention.check();
  await expect(edit).toBeVisible();
  await expect(page).toHaveURL(/attention%3Donly/u);
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "Edit filter Search knowledge" })
    .click();
  await expect(
    page.getByRole("textbox", { name: "Search workloads" })
  ).toBeFocused();
});

test("find a property and choose a value with the keyboard", async ({
  console,
  page,
}, testInfo) => {
  await page.goto(`${console.url}/pods?sort=name`);
  await page.getByText("Filter", { exact: true }).click();
  const finder = page.getByRole("searchbox", {
    name: "Find a filter or value",
  });
  await expect(finder).toBeFocused();
  await expect(page.locator(".filter-hits button").first()).toHaveText(
    "Namespace"
  );
  await finder.fill("a");
  const matches = page.locator(".filter-hits button");
  await finder.press("ArrowDown");
  await expect(matches.first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(matches.nth(1)).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await expect(finder).toBeFocused();
  await finder.press("ArrowUp");
  await expect(matches.last()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(finder).toBeFocused();
  await finder.fill("namesp");
  await expect(page.locator(".filter-hits button").first()).toHaveText(
    "Namespace"
  );
  await finder.press("Enter");
  await expect(page.getByRole("combobox", { name: "Namespace" })).toBeFocused();
  await finder.fill("sandbox");
  await finder.press("Enter");
  await expect(page).toHaveURL(/namespace=sandbox/u);
  const chip = page
    .locator(".collection-filter-chip")
    .filter({ hasText: "Namespace" });
  await expect(chip.locator(".filter-property")).toHaveText("Namespace");
  await expect(chip.locator(".filter-operator")).toHaveText("is");
  await expect(chip.locator(".filter-edit")).toHaveText("sandbox");
  await expect(page.locator(".collection-toolbar-count")).toHaveText("1");
  await finder.fill("no-such-choice");
  await expect(page.getByText("No matching filters or values")).toBeVisible();
  await finder.press("Escape");
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Edit filter Namespace sandbox" })
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Remove filter Namespace sandbox" })
    .click();
  await expect(page).not.toHaveURL(/namespace=/u);
  await page.goBack();
  await expect(page).toHaveURL(/namespace=sandbox/u);
  await page
    .getByRole("button", { name: "Edit filter Namespace sandbox" })
    .click();
  await finder.fill("agent");
  await page.screenshot({ path: testInfo.outputPath("finder.png") });
});

test("tabbing out of the filter closes it without moving focus", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/pods?namespace=sandbox`);
  const edit = page.getByRole("button", {
    name: "Edit filter Namespace sandbox",
  });
  const finder = page.getByRole("searchbox", {
    name: "Find a filter or value",
  });
  await edit.press("Enter");
  const namespace = page.getByRole("combobox", { name: "Namespace" });
  await expect(namespace).toBeFocused();
  await expect(finder).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(finder).toBeHidden();
  await expect(page.getByText("Saved views", { exact: true })).toBeFocused();
});

test("clicking a checkbox label keeps the filter open", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/workloads`);
  await page.getByText("Filter", { exact: true }).click();
  const finder = page.getByRole("searchbox", {
    name: "Find a filter or value",
  });
  const labels = page.locator(".collection-toolbar-panel label");
  await expect(finder).toBeFocused();
  await labels.filter({ hasText: "Show infrastructure" }).click();
  await expect(
    page.getByRole("checkbox", { name: "Show infrastructure" })
  ).toBeChecked();
  await expect(finder).toBeVisible();
});

test("object identity survives changing another filter and long names wrap", async ({
  console,
  page,
}, testInfo) => {
  const uid = "a".repeat(100);
  await page.setViewportSize({ height: 820, width: 390 });
  await page.goto(
    `${console.url}/events?involved=Pod%2Fcrashy&objectUid=${uid}&objectNamespace=sandbox&type=Warning`
  );
  await page.getByRole("button", { name: "Edit filter Type Warning" }).click();
  await page
    .getByRole("combobox", { name: "Event type" })
    .selectOption("Normal");
  await expect(page).toHaveURL(/type=Normal/u);
  await expect(page).toHaveURL(new RegExp(uid, "u"));
  await expect(page).toHaveURL(/objectNamespace=sandbox/u);
  const subject = page.getByRole("button", {
    name: "Edit filter Instance crashy · sandbox",
  });
  await expect(
    page.getByRole("group", { name: "Active filters" })
  ).not.toContainText(uid);
  await subject.click();
  await expect(
    page.getByRole("searchbox", { name: "Involved object" })
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("textbox", { name: "Object UID" })).toBeFocused();
  await page.screenshot({ path: testInfo.outputPath("object.png") });
  expect(
    await page
      .locator(".collection-toolbar")
      .evaluate((el) => el.scrollWidth <= el.clientWidth)
  ).toBe(true);
  const report = await new AxeBuilder({ page })
    .include(".collection-toolbar")
    .analyze();
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "Remove filter Instance crashy · sandbox" })
    .click();
  await expect(page).toHaveURL(/events\?type=Normal$/u);
  await page.goBack();
  await subject.click();
  await page
    .getByRole("searchbox", { name: "Involved object" })
    .fill("Pod/another");
  await expect(page).toHaveURL(/involved=Pod%2Fanother/u);
  await expect(page).not.toHaveURL(/objectUid=/u);
  await expect(page).toHaveURL(/objectNamespace=sandbox/u);
  expect(report.violations).toEqual([]);
});

for (const width of [390, 1280]) {
  for (const theme of ["light", "dark"]) {
    test(`filter choices fit at ${width} in ${theme}`, async ({
      console,
      page,
    }, testInfo) => {
      await page.setViewportSize({ height: 900, width });
      await page.goto(`${console.url}/pods?namespace=sandbox`);
      const shell = page.locator(".shell");
      if ((await shell.getAttribute("data-theme")) !== theme) {
        await page.getByRole("button", { name: /theme/iu }).click();
      }
      await expect(shell).toHaveAttribute("data-theme", theme);
      await page
        .getByRole("button", { name: "Edit filter Namespace sandbox" })
        .click();
      await page
        .getByRole("searchbox", { name: "Find a filter or value" })
        .fill("agent");
      await expect(page.locator(".filter-hits button").first()).toBeVisible();
      expect(
        await page
          .locator(".collection-toolbar")
          .evaluate((el) => el.scrollWidth <= el.clientWidth)
      ).toBe(true);
      await page.screenshot({
        path: testInfo.outputPath(`${theme}-${width}-pods.png`),
      });
    });
  }
}

test("Jobs restores a saved filter and dismisses the saved view with Escape", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/jobs?namespace=sandbox`);
  const summary = page.getByText("Saved views", { exact: true });
  await summary.click();
  await page
    .getByRole("textbox", { name: "Saved filter name" })
    .fill("My jobs");
  await page.getByRole("button", { name: "Save filter" }).click();
  const select = page.getByRole("combobox", { name: "Choose saved filter" });
  await expect(select).toContainText("My jobs");
  await page.goto(`${console.url}/jobs`);
  await summary.click();
  await select.selectOption("My jobs");
  await page.getByRole("button", { name: "Open filter" }).click();
  await expect(page).toHaveURL(/namespace=sandbox/u);
  await select.press("Escape");
  await expect(summary).toBeFocused();
});
