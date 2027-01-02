import { expect } from "playwright/test";
import type { Page } from "playwright/test";

import {
  openChat,
  openSecondChat,
  selectDefault,
  test,
} from "./hermes-agent-chat-fixture.ts";

const agentPath = "/api/hermes-agents";
const input = (page: Page) =>
  page.getByRole("textbox", { name: "Your question" });
const log = (page: Page) =>
  page.getByRole("log", { name: "Agent conversation" });
const send = (page: Page) => page.getByRole("button", { name: "Send message" });
const selectHomelab = async (page: Page) => {
  await page.getByRole("combobox", { name: "Chat with" }).click();
  await page
    .getByRole("option", { name: "Hermes · homelab · Available" })
    .click();
};

const firstDefault = "Synthetic default reply 1.";
const firstHomelab = "Synthetic homelab reply 1.";

export const registerHermesDelayTests = (width: number) => {
  test(`Hermes hides the previous transcript while a saved profile loads at ${width}px`, async ({
    context,
    hermesAgentConsole: { url },
    page,
  }, info) => {
    await openChat(page, url, width);
    await selectHomelab(page);
    await input(page).fill("Synthetic homelab question");
    await send(page).click();
    await expect(log(page).getByText(firstHomelab)).toBeVisible();
    await selectDefault(page);
    await input(page).fill("Synthetic default question");
    await send(page).click();
    await expect(log(page).getByText(firstDefault)).toBeVisible();

    const release = Promise.withResolvers<boolean>();
    const held = Promise.withResolvers<boolean>();
    const endpoint = `${url}${agentPath}/history`;
    await context.route(endpoint, async (route) => {
      const response = await route.fetch();
      const body = route.request().postDataJSON();
      if (body?.profile === "homelab") {
        held.resolve(true);
        await release.promise;
      }
      await route.fulfill({ response });
    });
    const second = await openSecondChat(context, url, width);
    await expect(log(second).getByText(firstDefault)).toBeVisible();
    await selectHomelab(second);
    await held.promise;
    // slop: release the intercepted response even when an assertion fails.
    try {
      await expect(log(second).getByText(firstDefault)).toHaveCount(0);
      await expect(
        second.getByText("Hermes fixture · homelab · Loading conversation…")
      ).toBeVisible();
      await second.screenshot({
        path: info.outputPath("hermes-profile-loading.png"),
      });
    } finally {
      release.resolve(true);
    }
    await expect(log(second).getByText(firstHomelab)).toBeVisible();
    await expect(log(second).getByText(firstDefault)).toHaveCount(0);
  });

  test(`Hermes displays the first successful send before history returns at ${width}px`, async ({
    hermesAgentConsole: { url },
    page,
  }, info) => {
    const release = Promise.withResolvers<boolean>();
    const held = Promise.withResolvers<boolean>();
    await page.route(`${url}${agentPath}/history`, async (route) => {
      const response = await route.fetch();
      held.resolve(true);
      await release.promise;
      await route.fulfill({ response });
    });
    await openChat(page, url, width);
    await selectDefault(page);
    await input(page).fill("Synthetic first successful question");
    await send(page).click();
    await held.promise;
    // slop: release the intercepted response even when an assertion fails.
    try {
      await expect(log(page).getByText(firstDefault)).toBeVisible();
      await expect(
        page.getByText("Hermes fixture · default · Available")
      ).toBeVisible();
      await page.screenshot({
        path: info.outputPath("hermes-first-reply.png"),
      });
    } finally {
      release.resolve(true);
    }
    await expect(log(page).getByText(firstDefault)).toHaveCount(1);
  });

  test(`Hermes recovers a rejected draft without silently replacing the next draft at ${width}px`, async ({
    hermesAgentConsole: { url },
    page,
  }, info) => {
    let release = Promise.withResolvers<boolean>();
    let held = Promise.withResolvers<boolean>();
    const rejected = "Synthetic rejected draft A";
    const next = "Synthetic next draft B";
    let requests = 0;
    await page.route(`${url}${agentPath}/send`, async (route) => {
      requests += 1;
      held.resolve(true);
      await release.promise;
      await route.fulfill({ status: 400 });
    });
    await openChat(page, url, width);
    await selectDefault(page);
    await input(page).fill(rejected);
    await send(page).click();
    await held.promise;
    // slop: release the intercepted response even when an assertion fails.
    try {
      await input(page).fill(next);
      await expect(send(page)).toBeDisabled();
    } finally {
      release.resolve(true);
    }
    const restore = page.getByRole("button", {
      name: "Restore rejected draft",
    });
    const dismiss = page.getByRole("button", {
      name: "Dismiss rejected draft",
    });
    await expect(restore).toBeVisible();
    await expect(input(page)).toHaveValue(next);
    await expect(send(page)).toBeDisabled();
    await page.screenshot({
      path: info.outputPath("hermes-rejected-draft-recovery.png"),
    });
    await restore.click();
    await expect(input(page)).toHaveValue(rejected);
    await expect(send(page)).toBeDisabled();
    await expect(restore).toHaveCount(0);
    expect(requests).toBe(1);

    release = Promise.withResolvers<boolean>();
    held = Promise.withResolvers<boolean>();
    await input(page).fill("Synthetic correction");
    await send(page).click();
    await held.promise;
    // slop: release the intercepted response even when an assertion fails.
    try {
      await input(page).fill(next);
    } finally {
      release.resolve(true);
    }
    await dismiss.click();
    await expect(input(page)).toHaveValue(next);
    await expect(send(page)).toBeEnabled();
    expect(requests).toBe(2);
    await expect(dismiss).toHaveCount(0);
  });
};
