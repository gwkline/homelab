import { readFile } from "node:fs/promises";

import { AxeBuilder } from "@axe-core/playwright";
import { Option, Schema } from "effect";
import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

for (const selection of ["mouse", "keyboard"] as const) {
  test(`a palette action selected by ${selection} opens confirmation before submitting`, async ({
    console,
    page,
  }) => {
    const submitted: unknown[] = [];
    await page.route(/\/rpc\/actions\/?$/u, async (route) => {
      const requests = route.request().postDataJSON();
      await route.fulfill({
        json: (Array.isArray(requests) ? requests : [requests]).map(
          (request) => {
            if (request.tag === "ExecuteAction") {
              submitted.push(request.payload);
            }
            return {
              _tag: "Exit",
              exit: {
                _tag: "Success",
                value:
                  request.tag === "CanExecuteActions"
                    ? true
                    : {
                        action: "Restart",
                        actor: "fixture",
                        at: "2026-12-22T00:00:00.000Z",
                        id: "action-1",
                        phase: "succeeded",
                        target: request.payload.target,
                      },
              },
              requestId: request.id,
            };
          }
        ),
      });
    });
    await page.goto(console.url);
    await page.keyboard.press("Control+k");
    const input = page.getByRole("combobox", { name: "Search commands" });
    await input.fill("Restart rollout · agents/knowledge-embedder");
    const result = page.getByRole("option", {
      name: /Restart rollout · agents\/knowledge-embedder/u,
    });
    await expect(result).toBeVisible();
    await (selection === "mouse" ? result.click() : input.press("Enter"));
    const dialog = page.getByRole("dialog", { name: "Restart rollout" });
    await expect(dialog).toBeVisible();
    expect(submitted).toEqual([]);
    await dialog.getByRole("button", { name: "Restart rollout" }).click();
    await expect(
      page.getByText("Action accepted by Kubernetes.")
    ).toBeVisible();
    expect(submitted).toEqual([
      expect.objectContaining({
        _tag: "Restart",
        confirmation: true,
        kind: "Deployment",
        target: expect.objectContaining({
          name: "knowledge-embedder",
          namespace: "agents",
        }),
      }),
    ]);
  });
}

test("clicking a palette object navigates to its detail page", async ({
  console,
  page,
}) => {
  await page.goto(console.url);
  await page.keyboard.press("Control+k");
  const input = page.getByRole("combobox", { name: "Search commands" });
  await input.fill("agent-2");
  await page.getByRole("option", { exact: true, name: "agent-2" }).click();
  await expect(page).toHaveURL(/\/machines\/agent-2$/u);
  await expect(
    page.getByRole("dialog", { name: "Command palette" })
  ).toHaveCount(0);
});

test("the shell palette opens from its shortcut and restores focus on Escape", async ({
  console,
  page,
}) => {
  await page.goto(console.url);
  const trigger = page.getByRole("button", { name: /Search/u });
  await trigger.click();
  const input = page.getByRole("combobox", { name: "Search commands" });
  await expect(input).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("dialog", { name: "Command palette" })
  ).toHaveCount(0);
  await expect(trigger).toBeFocused();

  await page.keyboard.press("Control+k");
  await expect(input).toBeFocused();
  await expect(
    page.getByRole("status").filter({ hasText: /results?$/u })
  ).toBeVisible();
  await input.fill("nothing-matches-this");
  await expect(page.getByText("No commands match.")).toBeVisible();
  await expect(
    page.getByRole("status").filter({ hasText: "0 results" })
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
});

test("the palette keeps common technical route names searchable", async ({
  console,
  page,
}) => {
  await page.goto(console.url);
  await page.keyboard.press("Control+k");
  const input = page.getByRole("combobox", { name: "Search commands" });
  // oxlint-disable no-await-in-loop -- input state is intentionally changed serially.
  for (const [query, result] of [
    ["workloads", "Apps"],
    ["cronjobs", "Automations"],
    ["jobs", "Automations"],
    ["automations", "Automations"],
    ["services", "Network"],
    ["networking", "Network"],
    ["network", "Network"],
    ["timeline", "Activity"],
    ["events", "Activity"],
    ["activity", "Activity"],
    ["knowledge", "Knowledge"],
    ["models", "Chat"],
    ["labeling", "Training"],
  ]) {
    await input.fill(query);
    await expect(
      page.getByRole("dialog", { name: "Command palette" }).getByText(result, {
        exact: true,
      })
    ).toBeVisible();
  }
  // oxlint-enable no-await-in-loop
});

test("route and palette modules load on first use instead of at shell startup", async ({
  console,
  page,
}) => {
  const manifestText = await readFile(
    new URL("../../web/dist/.vite/manifest.json", import.meta.url),
    "utf8"
  );
  const manifest = Option.getOrThrow(
    Schema.decodeUnknownOption(
      Schema.fromJsonString(
        Schema.Record(
          Schema.String,
          Schema.Struct({
            file: Schema.String,
            isDynamicEntry: Schema.optional(Schema.Boolean),
          })
        )
      )
    )(manifestText)
  );
  const chunk = (source: string) => {
    const entry = manifest[source];
    expect(entry, source).toBeDefined();
    expect(entry?.isDynamicEntry, source).toBe(true);
    return `/${entry?.file}`;
  };
  const palette = chunk("src/shell/command-palette.ts");
  const machines = chunk("src/machines/machines-page.ts");
  const machine = chunk("src/machines/machine-page.ts");

  const scripts: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.endsWith(".js")) {
      scripts.push(pathname);
    }
  });

  await page.goto(console.url);
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  expect(scripts).not.toContain(machines);
  expect(scripts).not.toContain(machine);
  expect(scripts).not.toContain(palette);

  await page.getByRole("button", { name: /Search/u }).click();
  await expect(
    page.getByRole("dialog", { name: "Command palette" })
  ).toBeVisible();
  expect(scripts).toContain(palette);
  await page.keyboard.press("Escape");

  await page
    .getByRole("navigation", { name: "Console" })
    .getByRole("link", { exact: true, name: "Machines" })
    .click();
  await expect(page.getByRole("heading", { name: "Machines" })).toBeVisible();
  expect(scripts).toContain(machines);
  expect(scripts).not.toContain(machine);

  await page.getByRole("link", { name: "agent-2" }).click();
  await expect(page.getByRole("heading", { name: "agent-2" })).toBeVisible();
  expect(scripts).toContain(machine);
});

test("mobile shell navigation wraps cleanly and keeps its keyboard focus visible", async ({
  console,
  page,
}) => {
  await page.setViewportSize({ height: 844, width: 320 });
  await page.goto(console.url);
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("link", { name: "Skip to main content" })
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Open menu" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Show chat" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: /Search/u })).toBeFocused();

  await page.getByRole("button", { name: "Open menu" }).click();
  const links = page.locator(".sidebar-link");
  await expect(links).toHaveCount(14);
  await expect(links.getByText("Training", { exact: true })).toBeVisible();
  await expect(
    page
      .locator("#console-navigation")
      .getByRole("link", { exact: true, name: "Chat" })
  ).toHaveCount(0);
  await expect(
    page
      .locator("#console-navigation")
      .getByRole("link", { exact: true, name: "Hermes" })
  ).toHaveCount(0);
  await expect(
    page.getByRole("link", { exact: true, name: "Knowledge" })
  ).toHaveCount(0);
  const bounds = await links.evaluateAll((items) =>
    items.map((item) => {
      const { height, width, x } = item.getBoundingClientRect();
      return { height, right: x + width, x };
    })
  );
  expect(
    bounds.every(
      ({ height, right, x }) => height >= 40 && x >= 0 && right <= 320
    )
  ).toBe(true);
  expect(
    await page.locator("body").evaluate((body) => body.scrollWidth)
  ).toBeLessThanOrEqual(320);
});

test("machine detail commands use loaded machines and restore the URL after reload", async ({
  console,
  page,
}) => {
  await page.goto(console.url);
  await page.keyboard.press("Control+k");
  const input = page.getByRole("combobox", { name: "Search commands" });
  await expect(input).toBeFocused();
  await input.fill("agent");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/machines\/agent-2$/u);
  await expect(page.getByRole("heading", { name: "agent-2" })).toBeVisible();
  await page.reload();
  await expect(page).toHaveURL(/\/machines\/agent-2$/u);
  await expect(page.getByRole("heading", { name: "agent-2" })).toBeVisible();
});

test("the open palette is axe-clean on phone and desktop in both themes", async ({
  console,
  page,
}, testInfo) => {
  await page.goto(console.url);
  // oxlint-disable no-await-in-loop -- each viewport/theme is checked serially with one palette instance.
  for (const width of [390, 1280]) {
    for (const theme of ["light", "dark"] as const) {
      await page.setViewportSize({ height: 900, width });
      await page.locator(".shell").evaluate((shell, value) => {
        shell.dataset.theme = value;
      }, theme);
      await page.getByRole("button", { name: /Search/u }).click();
      await expect(
        page.getByRole("dialog", { name: "Command palette" })
      ).toBeVisible();
      const results = await new AxeBuilder({ page })
        .include('[role="dialog"]')
        .analyze();
      expect(results.violations, `${theme} at ${width}px`).toEqual([]);
      await page.screenshot({
        path: testInfo.outputPath(`palette-${theme}-${width}.png`),
      });
      await page.keyboard.press("Escape");
    }
  }
});
