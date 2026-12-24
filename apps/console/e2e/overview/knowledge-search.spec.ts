import { Option, Schema } from "effect";
import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("Knowledge search is explicit, cited, keyboard usable, and keeps query out of URLs", async ({
  console,
  page,
}) => {
  await page.goto(console.url);
  await page.getByRole("link", { exact: true, name: "Knowledge" }).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/knowledge$/u);
  await expect(page.getByRole("heading", { name: "Knowledge" })).toBeVisible();
  const query = page.getByRole("searchbox", {
    name: "Search indexed knowledge",
  });
  await query.fill("synthetic query text");
  await page.keyboard.press("Enter");
  await expect(page.locator(".knowledge-result")).toHaveCount(2);
  await expect(page.locator(".knowledge-result").first()).toContainText(
    "Knowledge search integration"
  );
  await expect(
    page.getByRole("link", { name: "Open cited source" })
  ).toHaveAttribute(
    "href",
    "https://github.com/gwkline/homelab/blob/abc1234/docs/knowledge.md"
  );
  const first = page.locator(".knowledge-result").first();
  const body = first.locator(".knowledge-result-body");
  await expect(body.locator("strong")).toHaveText(
    "authenticated server adapter"
  );
  await expect(body.locator("li code")).toHaveText("hybrid");
  await expect(body.locator("pre code")).toContainText("run dev:server");
  await expect(first.locator(".knowledge-citation")).toContainText(
    "docs/knowledge.md › Console integration"
  );
  const toggle = first.getByRole("button", { name: "View in context" });
  await toggle.focus();
  await page.keyboard.press("Enter");
  const panel = first.locator(".knowledge-context-panel");
  await expect(panel.getByText("Source context")).toBeVisible();
  await expect(panel.getByText(/only matched passage/u)).toBeVisible();
  await expect(panel.locator('[aria-current="true"] strong')).toHaveText(
    "authenticated server adapter"
  );
  await expect(
    panel.getByRole("link", { name: "Open full document" })
  ).toHaveAttribute(
    "href",
    "https://github.com/gwkline/homelab/blob/abc1234/docs/knowledge.md#console-integration"
  );
  const hide = first.getByRole("button", { name: "Hide context" });
  await expect(hide).toBeFocused();
  await hide.click();
  await expect(panel).toHaveCount(0);
  await toggle.click();
  await query.press("Enter");
  await expect(toggle).toBeVisible();
  await expect(panel).toHaveCount(0);
  await expect(page).toHaveURL(`${console.url}/knowledge`);
  await page.reload();
  await expect(query).toHaveValue("");
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(
    "synthetic query text"
  );
});

test("Knowledge search shows denied and unconfigured responses without result content", async ({
  knowledgeDeniedConsole,
  knowledgeUnconfiguredConsole,
  page,
}) => {
  await page.goto(`${knowledgeDeniedConsole.url}/knowledge`);
  await expect(page.getByText("Corpus access was denied.")).toBeVisible();
  await page
    .getByRole("searchbox", { name: "Search indexed knowledge" })
    .fill("synthetic denied query");
  await page.getByRole("button", { exact: true, name: "Search" }).click();
  await expect(page.getByRole("alert")).toContainText("access was denied");
  await expect(page.locator(".knowledge-result")).toHaveCount(0);
  await page.goto(`${knowledgeUnconfiguredConsole.url}/knowledge`);
  await expect(
    page.getByText("Corpus management is not configured.")
  ).toBeVisible();
  await page
    .getByRole("searchbox", { name: "Search indexed knowledge" })
    .fill("synthetic unconfigured query");
  await page.getByRole("button", { exact: true, name: "Search" }).click();
  await expect(page.locator(".knowledge-status")).toContainText(
    "not configured"
  );
  await expect(page.locator(".knowledge-result")).toHaveCount(0);
});
test("Knowledge lists sources, confirms a sync, and tracks it until it finishes", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/knowledge`);
  await page.getByRole("button", { name: "Hide chat" }).click();
  const table = page.getByRole("table", { name: "Knowledge sources" });
  const repository = table.getByRole("row", { name: /gwkline\/homelab/u });
  const source = repository.getByRole("link", {
    name: "gwkline/homelab · docs @ main",
  });
  await expect(source).toHaveAttribute(
    "href",
    "https://github.com/gwkline/homelab/tree/main/docs"
  );
  await expect(source).toHaveAttribute("target", "_blank");
  await expect(repository).toContainText("18");
  await expect(table.getByText("The import did not finish.")).toBeVisible();
  const missingUrl = table.getByRole("row", {
    exact: false,
    name: "example/missing-url",
  });
  await expect(missingUrl).toContainText("Repository URL not configured");
  await expect(missingUrl.getByRole("link")).toHaveCount(0);
  await expect(missingUrl.getByRole("button", { name: "Sync" })).toHaveCount(0);
  await repository.getByRole("button", { name: "Sync" }).click();
  const dialog = page.getByRole("dialog", { name: "Sync source?" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Any new indexing jobs run separately.");
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(repository.getByRole("button", { name: "Sync" })).toBeFocused();
  await repository.getByRole("button", { name: "Sync" }).click();
  await dialog.getByRole("button", { name: "Start sync" }).click();
  await expect(repository.getByText("Running", { exact: true })).toBeVisible();
  await expect(repository.getByRole("button", { name: "Sync" })).toBeDisabled();
  await expect(page.locator(".knowledge-job")).toContainText(
    "Source scan finished. Any new indexing jobs run separately."
  );
  await expect(repository).toContainText("19");
  await expect(repository.getByRole("button", { name: "Sync" })).toBeEnabled();
  await page.getByRole("link", { name: "Activity" }).click();
  const entries = page.getByText(
    /Sync Knowledge source · personal\/personal-homelab/u
  );
  await expect(entries).toHaveText([/succeeded/u, /requested/u]);
});

test("examples and pending options only search on explicit submit", async ({
  console,
  page,
}) => {
  const searches: string[] = [];
  await page.routeWebSocket("**/rpc/knowledge", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((frame) => {
      if (typeof frame === "string" && frame.includes("Backups")) {
        searches.push(frame);
      }
      server.send(frame);
    });
  });
  await page.goto(`${console.url}/knowledge`);
  await page.getByRole("button", { name: "Backups" }).click();
  const input = page.getByRole("searchbox");
  await expect(input).toHaveValue("Backups");
  const options = page.locator(".knowledge-options summary");
  await options.focus();
  await page.keyboard.press("Enter");
  const mode = page.getByLabel("Retrieval mode");
  await mode.selectOption("bm25");
  await page.getByRole("combobox", { name: "Results" }).selectOption("5");
  await options.click();
  await expect(options).toContainText("Keyword · 5 results");
  expect(searches).toHaveLength(0);
  await input.press("Enter");
  await expect(page.locator(".knowledge-result")).toHaveCount(2);
  expect(searches[0]).toContain('"mode":"bm25"');
  expect(searches[0]).toContain('"topK":5');
  await options.click();
  await mode.selectOption("vector");
  await page.getByRole("combobox", { name: "Results" }).selectOption("20");
  await input.fill("Backups guide");
  await expect(options).toContainText("Semantic · 20 results");
  await input.press("Enter");
  await expect.poll(() => searches.length).toBe(2);
  expect(searches[1]).toContain('"mode":"vector"');
  expect(searches[1]).toContain('"topK":20');
  expect(searches[1]).toContain("Backups guide");
});

test("pending, empty and unavailable searches stay distinct on phones", async ({
  console,
  page,
}) => {
  await page.setViewportSize({ height: 850, width: 320 });
  let response = "pending";
  const release = Promise.withResolvers<boolean>();
  await page.routeWebSocket("**/rpc/knowledge", (socket) => {
    const server = socket.connectToServer();
    server.onMessage(async (frame) => {
      if (
        typeof frame !== "string" ||
        !frame.includes("Knowledge search integration")
      ) {
        socket.send(frame);
        return;
      }
      if (response === "pending") {
        await release.promise;
      }
      const message = Option.getOrThrow(
        Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))(frame)
      );
      const replacement =
        response === "empty"
          ? {
              _tag: "available",
              response: {
                hits: [],
                mode: "hybrid",
                namespace: "fixture",
                totalCandidates: 0,
              },
            }
          : { _tag: "unavailable" };
      socket.send(
        `${JSON.stringify(message, (_key, value) =>
          value?._tag === "available" ? replacement : value
        )}\n`
      );
    });
  });
  await page.goto(`${console.url}/knowledge`);
  const input = page.getByRole("searchbox");
  await input.fill("example");
  await input.press("Enter");
  await expect(page.getByText("Searching documents…")).toBeVisible();
  response = "empty";
  release.resolve(true);
  await expect(page.getByText(/No matches/u)).toBeVisible();
  response = "unavailable";
  await input.press("Enter");
  await expect(page.getByRole("alert")).toContainText("unavailable");
  await expect(page.locator(".knowledge-result")).toHaveCount(0);
});

test("long source paths wrap on a narrow phone", async ({ page, console }) => {
  const source = `https://docs.example.test/${"path".repeat(65)}`;
  await page.routeWebSocket("**/rpc/knowledge", (socket) => {
    const server = socket.connectToServer();
    server.onMessage((frame) =>
      socket.send(
        typeof frame === "string"
          ? frame.replace(
              '"sourcePath":"docs/knowledge.md"',
              `"sourcePath":"${source}"`
            )
          : frame
      )
    );
  });
  await page.setViewportSize({ height: 850, width: 320 });
  await page.goto(`${console.url}/knowledge`);
  await page.getByRole("searchbox").fill("example");
  await page.getByRole("searchbox").press("Enter");
  await expect(page.getByText(source)).toBeVisible();
  expect(
    await page
      .locator(".knowledge-page")
      .evaluate((el) => el.scrollWidth <= el.clientWidth)
  ).toBe(true);
});
