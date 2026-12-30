import {
  agentPath,
  Conversation,
  SendRequest,
} from "@homelab/api/hermes-agent";
import { Schema } from "effect";
import { expect } from "playwright/test";
import type { Page } from "playwright/test";

import { test } from "../parity/harness.ts";

const agentOption = "Hermes · default · Available";
const agentStatus = "Hermes fixture · default · Available";
const questions = ["Synthetic slow question", "Synthetic retry question"];
const turns = questions.map((question, index) => ({
  answer: `Synthetic default reply ${index + 1}.`,
  question,
}));

const openChat = async (page: Page, url: string, width: number) => {
  await page.setViewportSize({ height: width === 390 ? 844 : 900, width });
  if (width === 390) {
    await page.goto(url);
    await page.getByRole("button", { name: "Show chat" }).click();
  } else {
    await page.goto(`${url}/ask`);
  }
};

for (const width of [390, 1440]) {
  test(`Hermes agent waits, reports a lost reply, and retries exactly once at ${width}px`, async ({
    hermesAgentConsole,
    page,
  }, info) => {
    const release = Promise.withResolvers<void>();
    const requests: SendRequest[] = [];
    const accepted: Conversation[] = [];
    const endpoint = `${hermesAgentConsole.url}${agentPath}`;
    await page.route(`${endpoint}/send`, async (route) => {
      const request = Schema.decodeUnknownSync(SendRequest)(
        route.request().postDataJSON()
      );
      const attempt = requests.push(request);
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      accepted.push(
        Schema.decodeUnknownSync(Conversation)(await response.json())
      );
      if (attempt === 1) {
        await release.promise;
      }
      if (attempt === 2) {
        await route.fulfill({ status: 500 });
      } else {
        await route.fulfill({ response });
      }
    });

    await openChat(page, hermesAgentConsole.url, width);
    const picker = page.getByRole("combobox", { name: "Chat with" });
    await picker.click();
    await page.getByRole("option", { name: agentOption, exact: true }).click();
    await expect(page.getByText(agentStatus, { exact: true })).toBeVisible();
    const input = page.getByRole("textbox", { name: "Your question" });
    const send = page.getByRole("button", { name: "Send message" });
    const log = page.getByRole("log", { name: "Agent conversation" });
    const [slow, retry] = turns;
    await input.fill(slow.question);
    await send.click();
    // slop: release the intercepted browser response even when an assertion fails.
    try {
      await expect(page.getByText("Sending…", { exact: true })).toBeVisible();
      await expect.poll(() => accepted.length).toBe(1);
      await expect(log.getByText(slow.answer, { exact: true })).toHaveCount(0);
      await input.fill("Synthetic duplicate attempt");
      await expect(send).toBeDisabled();
      await input.press("Enter");
      await expect(input).toHaveValue("Synthetic duplicate attempt");
      expect(requests).toHaveLength(1);
    } finally {
      release.resolve();
    }
    await expect(log.getByText(slow.answer, { exact: true })).toBeVisible();
    await input.fill(retry.question);
    await send.click();
    await expect(
      page.getByText(
        "Couldn’t confirm the message. Retry when this profile is available.",
        { exact: true }
      )
    ).toBeVisible();
    await expect(picker).toContainText(agentOption);
    await expect(log.getByText(retry.question, { exact: true })).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("hermes-retry.png") });
    await page.getByRole("button", { name: "Retry message" }).click();
    await expect(log.getByText(retry.answer, { exact: true })).toBeVisible();
    expect(requests).toHaveLength(3);
    expect(requests[1]).toEqual({
      profile: "default",
      requestId: expect.any(String),
      sessionId: accepted[0].sessionId,
      text: retry.question,
    });
    expect(requests[2]).toEqual(requests[1]);
    expect(accepted[2]).toEqual(accepted[1]);
    const history = await page.request.post(`${endpoint}/history`, {
      data: { profile: "default", sessionId: accepted[0].sessionId },
      headers: { "tailscale-user-login": "fixture@example.test" },
    });
    expect(history.status()).toBe(200);
    expect(await history.json()).toEqual({
      profile: "default",
      sessionId: accepted[0].sessionId,
      turns,
    });
    for (const { answer, question } of turns) {
      await expect(log.getByText(question, { exact: true })).toHaveCount(1);
      await expect(log.getByText(answer, { exact: true })).toHaveCount(1);
    }
  });

  test(`Hermes agent denies the viewer and stays out of their picker at ${width}px`, async ({
    hermesAgentConsole,
    page,
  }) => {
    const headers = { "tailscale-user-login": "viewer@example.test" };
    await page.setExtraHTTPHeaders(headers);
    const endpoint = `${hermesAgentConsole.url}${agentPath}`;
    const listing = page.waitForResponse(endpoint);
    await openChat(page, hermesAgentConsole.url, width);
    expect((await listing).status()).toBe(403);
    const sessionId = "10000000-0000-4000-8000-000000000001";
    const history = { profile: "default", sessionId };
    for (const [operation, data] of [
      ["history", history],
      [
        "send",
        { ...history, requestId: sessionId, text: "Synthetic denied question" },
      ],
    ] as const) {
      expect(
        (
          await page.request.post(`${endpoint}/${operation}`, { data, headers })
        ).status()
      ).toBe(403);
    }
    const picker = page.getByRole("combobox", { name: "Chat model" });
    await picker.click();
    await expect(
      page.getByRole("option", { name: "Qwen 3 8B · Homelab" })
    ).toBeVisible();
    await expect(page.getByRole("option", { name: /^Hermes ·/u })).toHaveCount(
      0
    );
    await expect(page.getByRole("combobox", { name: "Chat with" })).toHaveCount(
      0
    );
  });
}
