import { Option, Schema } from "effect";
import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("the composer wraps, expands manually and supports keyboard sending", async ({
  console,
  page,
}, testInfo) => {
  await page.setViewportSize({ height: 844, width: 390 });
  await page.goto(`${console.url}/ask`);
  const input = page.getByRole("textbox", { name: "Your question" });
  const send = page.getByRole("button", { name: "Send message" });
  const composer = page.locator(".ask-composer");
  await expect(send).toBeDisabled();
  await expect(composer).toHaveAttribute("data-expanded", "");
  await page
    .getByRole("button", { name: "Use automatic composer size" })
    .click();
  await expect(composer).not.toHaveAttribute("data-wrapped", "");
  await input.fill(
    "A longer message that should wrap even without an explicit newline."
  );
  await expect(composer).toHaveAttribute("data-wrapped", "");
  await input.fill("Hello");
  await expect(composer).not.toHaveAttribute("data-wrapped", "");
  await page.getByRole("button", { name: "Expand composer" }).click();
  await expect(composer).toHaveAttribute("data-expanded", "");
  await page
    .getByRole("button", { name: "Use automatic composer size" })
    .click();
  await expect(composer).not.toHaveAttribute("data-expanded", "");
  await input.fill("Hi");
  await input.press("End");
  await input.press("Shift+Enter");
  await expect(input).toHaveValue("Hi\n");
  await expect(composer).toHaveAttribute("data-wrapped", "");
  await page.screenshot({
    path: testInfo.outputPath("composer-multiline.png"),
  });
  await input.press("Enter");
  await expect(page.getByRole("log")).toContainText("Hi");
  await expect(input).toHaveValue("");
  await expect(send).toBeDisabled();
});

test("Ask lists Homelab and Mac models and uses the selected backend", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/ask`);
  const picker = page.getByRole("combobox", { name: "Chat model" });
  await expect(picker).toContainText("Qwen 3 8B · Homelab");
  await picker.click();
  await expect(
    page.getByRole("option", { name: "Gemma 4 E4B · Homelab" })
  ).toBeVisible();
  await page.getByRole("option", { name: "Qwen 4 35B-A3B · Mac MLX" }).click();
  await expect(picker).toContainText("Qwen 4 35B-A3B · Mac MLX");
  await expect(
    page.getByText("Mac model list reachable", { exact: true })
  ).toBeVisible();
  const input = page.getByRole("textbox", { name: "Your question" });
  await input.fill("Which machines need attention?");
  await input.press("Enter");
  await expect(
    page.getByRole("log").getByText("qwen4:35b-a3b · Mac")
  ).toBeVisible();
  await picker.click();
  await page.getByRole("option", { name: "Gemma 4 E4B · Homelab" }).click();
  await input.fill("Summarize pod health");
  await input.press("Enter");
  await expect(
    page.getByRole("log").getByText("gemma4:e4b · Homelab")
  ).toBeVisible();
});

test("Ask keeps configured Mac selectable when model discovery is unsupported", async ({
  console,
  page,
}) => {
  await page.routeWebSocket("**/rpc/ask", (socket) => {
    const server = socket.connectToServer();
    server.onMessage((frame) =>
      socket.send(
        typeof frame === "string"
          ? frame
              .replaceAll('"macOnline":true', '"macOnline":false')
              .replaceAll('"macStatus":"listed"', '"macStatus":"unsupported"')
          : frame
      )
    );
  });
  await page.goto(`${console.url}/ask`);
  await page.getByRole("combobox", { name: "Chat model" }).click();
  await page.getByRole("option", { name: "Qwen 4 35B-A3B · Mac MLX" }).click();
  await expect(
    page.getByText("Mac model list unavailable", { exact: true })
  ).toBeVisible();
  await expect(
    page.getByRole("status").filter({ hasText: "Mac chat status unknown" })
  ).toBeVisible();
});

test("Ask submits a starter prompt immediately without clearing a draft", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/ask`);
  const input = page.getByRole("textbox", { name: "Your question" });
  const draft = "What about the pods?";
  await input.fill(draft);
  await page
    .getByRole("button", { name: "What needs attention right now?" })
    .click();
  const conversation = page.getByRole("log");
  await expect(
    conversation.getByText("What needs attention right now?", { exact: true })
  ).toBeVisible();
  await expect(conversation).toContainText("4 of 5 machines report ready.");
  await expect(
    page.getByRole("button", { name: "What needs attention right now?" })
  ).toHaveCount(0);
  await expect(input).toHaveValue(draft);
  await input.press("Enter");
  await expect(conversation.getByText(draft, { exact: true })).toBeVisible();
  await expect(input).toHaveValue("");
  await expect(
    page.getByRole("button", { name: "Use automatic composer size" })
  ).toHaveAttribute("aria-pressed", "true");
});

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
    .getByRole("navigation", { name: "Console" })
    .getByRole("link", { exact: true, name: "Chat" })
    .click();
  await expect(
    page.getByRole("heading", { exact: true, name: "Chat" })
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
  await expect(page.locator(".ask-source-type").first()).toHaveText(
    "· Knowledge"
  );
  await expect(page.getByRole("log")).toContainText(
    "Knowledge: 2 matching sources"
  );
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

test("Ask preserves unknown machine readiness in answers and citations", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/ask`);
  const input = page.getByRole("textbox", { name: "Your question" });
  await input.fill("Which machines need attention?");
  await input.press("Enter");
  const answer = page.getByRole("log");
  await expect(answer).toContainText("4 of 5 machines report ready.");
  await expect(answer).toContainText("agent-3: Readiness unknown");
  await expect(answer).not.toContainText(/agent-3: not ready/iu);
  await page.getByText(/Sources \(\d+\) and coverage/u).click();
  const link = page.getByRole("link", { exact: true, name: "Machines" });
  const citation = answer.getByRole("listitem").filter({ has: link });
  await expect(citation).toContainText("4 of 5 machines report ready.");
  await expect(citation).toContainText("agent-3: Readiness unknown");
});

test("Ask shows direct sources before accepting a question when no model is configured", async ({
  console,
  page,
}) => {
  await page.routeWebSocket("**/rpc/ask", (socket) => {
    const server = socket.connectToServer();
    server.onMessage((frame) =>
      socket.send(
        typeof frame === "string"
          ? frame.replaceAll('"value":"configured"', '"value":"unconfigured"')
          : frame
      )
    );
  });
  await page.goto(`${console.url}/ask`);
  await expect(
    page.getByText("Ask is off because no chat model is configured.")
  ).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: "Your question" })
  ).toHaveCount(0);
  await expect(
    page.getByRole("link", { exact: true, name: "Knowledge search" })
  ).toHaveAttribute("href", "/knowledge");
});

test("Ask retries an unanswered question without duplicating it or losing the next draft", async ({
  console,
  page,
}) => {
  let failOnce = true;
  await page.routeWebSocket("**/rpc/ask", (socket) => {
    const server = socket.connectToServer();
    server.onMessage((frame) => {
      if (
        failOnce &&
        typeof frame === "string" &&
        frame.includes('"answered"')
      ) {
        failOnce = false;
        const response = Option.getOrThrow(
          Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))(
            frame
          )
        );
        socket.send(
          `${JSON.stringify(response, (_key, value) =>
            value?._tag === "answered" ? { _tag: "unavailable" } : value
          )}\n`
        );
      } else {
        socket.send(frame);
      }
    });
  });
  await page.goto(`${console.url}/ask`);
  const input = page.getByRole("textbox", { name: "Your question" });
  const question = "Which machines need attention?";
  await input.fill(question);
  await input.press("Enter");
  const conversation = page.getByRole("log");
  await expect(conversation).toContainText(
    "The selected chat model didn’t return an answer."
  );
  await input.fill("What about the pods?");
  await page.getByRole("button", { name: "Retry last question" }).click();
  await expect(conversation).toContainText("4 of 5 machines report ready.");
  await expect(conversation.getByText(question, { exact: true })).toHaveCount(
    1
  );
  await expect(input).toHaveValue("What about the pods?");
});
