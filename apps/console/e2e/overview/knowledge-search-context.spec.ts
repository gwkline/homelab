import { chmodSync, mkdirSync } from "node:fs";
import path from "node:path";

import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "playwright/test";
import type { Page } from "playwright/test";

import { test } from "../parity/harness.ts";

// A width or a contrast ratio read while a CSS transition is still running is
// an in-between value, so each reading waits for the running ones to end.
const transitionsSettled = (page: Page) =>
  page.evaluate(async () => {
    await Promise.allSettled(
      document
        .getAnimations()
        .filter((animation) => animation instanceof CSSTransition)
        .map((animation) => animation.finished)
    );
  });

test("Knowledge search has no overflow and passes axe across themes and widths", async ({
  console,
  page,
}, testInfo) => {
  // oxlint-disable no-await-in-loop -- each theme and viewport needs a stable screenshot.
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ height: 900, width });
    for (const theme of ["light", "dark"] as const) {
      await page.goto(`${console.url}/knowledge`);
      const current = await page.locator(".shell").getAttribute("data-theme");
      if (current !== theme) {
        await page.getByRole("button", { name: /theme/iu }).click();
      }
      await expect(
        page.getByRole("heading", { name: "Knowledge" })
      ).toBeVisible();
      await expect(
        page.getByText("gwkline/homelab · docs").filter({ visible: true })
      ).toBeVisible();
      await expect(
        page
          .getByText("GitHub", { exact: true })
          .filter({ visible: true })
          .first()
      ).toBeVisible();
      const size = await page.evaluate(() => ({
        body: document.body.scrollWidth,
        viewport: innerWidth,
      }));
      expect(size.body).toBeLessThanOrEqual(size.viewport);
      if (width === 1280) {
        await page.getByRole("button", { exact: true, name: "Panel" }).click();
        await expect(
          page.locator(".workspace.workspace-chat-collapsed")
        ).toBeVisible();
        await transitionsSettled(page);
        const viewport = page.locator(".knowledge-source-wide .table-viewport");
        await expect(viewport).toBeVisible();
        const table = await viewport.evaluate((element) => ({
          content: element.scrollWidth,
          visible: element.clientWidth,
        }));
        expect(table.content).toBeLessThanOrEqual(table.visible);
        for (const name of ["Documents", "Chunks"]) {
          const header = page.getByRole("columnheader", { name });
          await expect(header).toHaveCSS("text-align", "end");
          await expect(header).not.toHaveCSS("padding-inline-end", "0px");
        }
      }
      const screenshot = testInfo.outputPath(`knowledge-${theme}-${width}.png`);
      mkdirSync(path.dirname(screenshot), { mode: 0o700, recursive: true });
      await page.screenshot({ fullPage: true, path: screenshot });
      chmodSync(screenshot, 0o600);
      await expect(page.locator(".shell")).toHaveAttribute("data-theme", theme);
      await transitionsSettled(page);
      const accessibility = await new AxeBuilder({ page }).analyze();
      expect(accessibility.violations).toEqual([]);
      const input = page.getByRole("searchbox");
      await input.fill("synthetic query text");
      await input.press("Enter");
      await expect(page.locator(".knowledge-result")).toHaveCount(2);
      await page
        .getByRole("button", { name: "View in context" })
        .first()
        .click();
      await expect(page.locator(".knowledge-context-panel")).toBeVisible();
      if (width < 1280) {
        await expect(
          page.getByRole("link", { name: "gwkline/homelab · docs @ main" })
        ).toHaveAttribute(
          "href",
          "https://github.com/gwkline/homelab/tree/main/docs"
        );
      }
      expect(
        await page.evaluate(() => document.body.scrollWidth)
      ).toBeLessThanOrEqual(width);
      await page.screenshot({
        fullPage: true,
        path: testInfo.outputPath(`results-${theme}-${width}.png`),
      });
      await page.getByText("Source details").first().click();
      await expect(page.getByText("Characters 180–420")).toBeVisible();
      const results = await new AxeBuilder({ page }).analyze();
      expect(results.violations).toEqual([]);
    }
  }
  // oxlint-enable no-await-in-loop
});

test("context marks the selected passage and shows other matches in source order", async ({
  console,
  page,
}) => {
  await page.routeWebSocket("**/rpc/knowledge", (socket) => {
    const server = socket.connectToServer();
    server.onMessage((frame) =>
      socket.send(
        typeof frame === "string"
          ? frame
              .replace(
                '"sourceId":"fixture-notes"',
                '"sourceId":"gwkline/homelab"'
              )
              .replace('"sourcePath":null', '"sourcePath":"docs/knowledge.md"')
              .replace(
                '"value":"Retrieval"}]',
                '"value":"Retrieval"},{"end":179,"start":50,"type":"offset"}]'
              )
          : frame
      )
    );
  });
  await page.goto(`${console.url}/knowledge`);
  const query = page.getByRole("searchbox");
  await query.fill("console search");
  await query.press("Enter");
  await page.getByRole("button", { name: "View in context" }).first().click();
  const passages = page.locator(".knowledge-context-passage");
  await expect(passages).toHaveCount(2);
  await expect(passages.first()).toContainText("matched passages");
  await expect(passages.last()).toHaveAttribute("aria-current", "true");
});

test("code excerpts preserve line breaks and indentation in results and context", async ({
  console,
  page,
}) => {
  const code = "# Console settings\nserver:\n  port: 8080\n  tls: true";
  await page.routeWebSocket("**/rpc/knowledge", (socket) => {
    const server = socket.connectToServer();
    server.onMessage((frame) =>
      socket.send(
        typeof frame === "string"
          ? frame
              .replace('"sourcePath":null', '"sourcePath":"console.yaml"')
              .replace(
                /"text":"Search returns [^"]+"/u,
                `"text":${JSON.stringify(code)}`
              )
          : frame
      )
    );
  });
  await page.goto(`${console.url}/knowledge`);
  const query = page.getByRole("searchbox");
  await query.fill("console settings");
  await query.press("Enter");
  const hit = page.locator(".knowledge-result").last();
  const excerpt = hit.locator("pre.knowledge-code-excerpt");
  await expect(excerpt).toHaveCSS("white-space", "pre-wrap");
  expect(await excerpt.textContent()).toBe(code);
  await hit.getByRole("button", { name: "View in context" }).click();
  const context = hit.locator(
    ".knowledge-context-panel .knowledge-code-excerpt"
  );
  await expect(context).toBeVisible();
  expect(await context.textContent()).toBe(code);
});

test("only Markdown paths and notes render as Markdown", async ({
  console,
  page,
}) => {
  const text = "RUN prepare && \\\n  **literal**";
  await page.routeWebSocket("**/rpc/knowledge", (socket) => {
    const server = socket.connectToServer();
    server.onMessage((frame) =>
      socket.send(
        typeof frame === "string"
          ? frame
              .replace(
                '"sourcePath":"docs/knowledge.md"',
                '"sourcePath":"docs/knowledge.MDOWN"'
              )
              .replace('"sourcePath":null', '"sourcePath":"Dockerfile"')
              .replace(
                /"text":"Search returns [^"]+"/u,
                `"text":${JSON.stringify(text)}`
              )
          : frame
      )
    );
  });
  await page.goto(`${console.url}/knowledge`);
  const query = page.getByRole("searchbox");
  await query.fill("build instructions");
  await query.press("Enter");
  const hits = page.locator(".knowledge-result");
  await expect(
    hits.first().locator(".knowledge-result-body strong")
  ).toHaveText("authenticated server adapter");
  const code = hits.last().locator("pre.knowledge-code-excerpt code");
  await expect(code).toBeVisible();
  expect(await code.textContent()).toBe(text);
});
