import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "playwright/test";

import type { ConsoleServer } from "../parity/fixture-types.ts";
import { startConsole, test } from "../parity/harness.ts";

const offlineTest = test.extend<{ modelsOfflineConsole: ConsoleServer }>({
  modelsOfflineConsole: async ({ browserName: _browserName }, use) => {
    const server = await startConsole(
      false,
      undefined,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      "available",
      true
    );
    await use(server);
    await server.close();
  },
});

test("full-page Chat keeps the draft and restores the Console panel", async ({
  console,
  page,
}, testInfo) => {
  await page.setViewportSize({ height: 900, width: 1280 });
  await page.goto(console.url);
  const chat = page.getByRole("region", { name: "Chat workspace" });
  const panel = page.locator("#main");
  const draft = chat.getByRole("textbox", { name: "Your question" });
  const expand = page.getByRole("button", { exact: true, name: "Chat" });
  const restore = page.getByRole("button", { exact: true, name: "Split" });
  await expect(restore).toHaveAttribute("aria-pressed", "true");
  await draft.fill("Keep this draft");
  const split = await chat.boundingBox();
  await expand.click();
  await expect(panel).toBeHidden();
  await expect(expand).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.getByRole("link", { name: "Skip to main content" })
  ).toBeHidden();
  await expect(draft).toHaveValue("Keep this draft");
  await expect
    .poll(async () => {
      const box = await chat.boundingBox();
      return box?.width ?? 0;
    })
    .toBeGreaterThan(split?.width ?? 0);
  await page.screenshot({ path: testInfo.outputPath("chat-full-desktop.png") });

  await restore.click();
  await expect(panel.getByRole("heading", { name: "Overview" })).toBeVisible();
  await expect(restore).toHaveAttribute("aria-pressed", "true");
  await expect(draft).toHaveValue("Keep this draft");

  await expand.click();
  await page.getByRole("link", { exact: true, name: "Overview" }).click();
  await expect(panel.getByRole("heading", { name: "Overview" })).toBeVisible();
  await expect(expand).toBeVisible();

  await expand.click();
  await page.setViewportSize({ height: 844, width: 390 });
  await expect(panel).toBeHidden();
  await expect(draft).toHaveValue("Keep this draft");
  await page.screenshot({ path: testInfo.outputPath("chat-full-mobile.png") });
  await page.getByRole("button", { name: "Show Console panel" }).click();
  await expect(panel.getByRole("heading", { name: "Overview" })).toBeVisible();
  await expect(chat).toBeHidden();
  await page.getByRole("button", { name: "Show chat" }).click();
  await expect(draft).toHaveValue("Keep this draft");
  await expect(panel).toBeHidden();
});

test("new questions scroll into view in an overflowing chat", async ({
  console,
  page,
}) => {
  await page.setViewportSize({ height: 430, width: 390 });
  await page.goto(`${console.url}/ask`);
  const picker = page.getByRole("combobox", { name: "Chat model" });
  await picker.click();
  await page.getByRole("option", { name: "Gavin Voice · Current" }).click();
  const draft = page.getByRole("textbox", { name: "Your question" });
  await draft.fill("A long line to make the conversation scroll. ".repeat(10));
  await draft.press("Enter");
  const conversation = page.getByRole("log");
  await expect(conversation).toContainText("Sounds great, I’ll see you there!");
  await page.locator(".ask-scroll").evaluate((node) => node.scrollTo(0, 0));
  await draft.fill("Can you make it tomorrow?");
  await draft.press("Enter");
  await expect(
    conversation.getByText("Can you make it tomorrow?")
  ).toBeInViewport();
});

test("voice chat submits a 4,000-character prompt without truncation", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/ask`);
  const picker = page.getByRole("combobox", { name: "Chat model" });
  await picker.click();
  await page.getByRole("option", { name: "Gavin Voice · Current" }).click();
  const draft = page.getByRole("textbox", { name: "Your question" });
  const prompt = "Can you make it to dinner? ".repeat(160).slice(0, 4000);
  await expect(draft).toHaveAttribute("maxlength", "4000");
  await draft.fill(prompt);
  await expect(draft).toHaveValue(prompt);
  await draft.press("Enter");
  const conversation = page.getByRole("log");
  await expect(conversation).toContainText(prompt.trim());
  await expect(conversation).toContainText("Sounds great, I’ll see you there!");
});

test("the legacy Models URL opens Chat and both voice registers answer in the thread", async ({
  console,
  page,
}, testInfo) => {
  await page.setViewportSize({ height: 844, width: 390 });
  await page.goto(`${console.url}/models`);
  const chat = page.getByRole("region", { name: "Chat workspace" });
  await expect(
    chat.getByRole("heading", { exact: true, name: "Chat" })
  ).toBeVisible();
  await expect(chat.getByRole("group", { name: "Chat views" })).toHaveCount(0);
  const picker = chat.getByRole("combobox", { name: "Chat model" });
  await picker.click();
  await page.getByRole("option", { name: "Gavin Voice · Current" }).click();
  await expect(
    chat.getByRole("button", { name: "Write a quick thank-you note." })
  ).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("voice-empty-mobile.png"),
  });
  const draft = chat.getByRole("textbox", { name: "Your question" });
  await draft.fill("Can you make it to dinner?");
  await draft.press("Enter");
  const conversation = chat.getByRole("log");
  await expect(conversation).toContainText("Sounds great, I’ll see you there!");
  await picker.click();
  await page.getByRole("option", { name: "Gavin Voice · Classic" }).click();
  await draft.fill("What about lunch?");
  await chat.getByRole("button", { name: "Send message" }).click();
  await expect(conversation).toContainText(
    "I think I can make it. See you then!"
  );
  await expect(conversation.getByText(/Sources/u)).toHaveCount(0);
  await expect(
    chat.getByRole("heading", { name: "Email classifier" })
  ).toHaveCount(0);
  const accessibility = await new AxeBuilder({ page }).analyze();
  expect(accessibility.violations).toEqual([]);
  await page.screenshot({
    path: testInfo.outputPath("voice-switch-mobile.png"),
  });
  await expect(page).toHaveURL(/\/models$/u);
  await page.reload();
  await expect(draft).toHaveValue("");
  await expect(conversation.getByText("What about lunch?")).toHaveCount(0);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(
    "What about lunch?"
  );
});

offlineTest(
  "an unreachable voice model can be retried with another model",
  async ({ modelsOfflineConsole, page }, testInfo) => {
    await page.goto(`${modelsOfflineConsole.url}/ask`);
    const picker = page.getByRole("combobox", { name: "Chat model" });
    await picker.click();
    await expect(
      page.getByRole("option", { name: "Gavin Voice · Classic" })
    ).toHaveCount(0);
    await page.getByRole("option", { name: "Gavin Voice · Current" }).click();
    const draft = page.getByRole("textbox", { name: "Your question" });
    const question = "Which machines need attention?";
    await draft.fill(question);
    await draft.press("Enter");
    const conversation = page.getByRole("log");
    await expect(conversation).toContainText(
      "The selected chat model didn’t return an answer."
    );
    await page.screenshot({
      path: testInfo.outputPath("voice-unreachable.png"),
    });
    await picker.click();
    await page.getByRole("option", { name: "Qwen 3 8B · Homelab" }).click();
    await page.getByRole("button", { name: "Retry last question" }).click();
    await expect(conversation).toContainText("4 of 5 machines report ready.");
    await expect(conversation.getByText(question, { exact: true })).toHaveCount(
      1
    );
  }
);
