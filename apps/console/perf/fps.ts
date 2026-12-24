import path from "node:path";
// The 10k-row benchmark drives the production browser app through its real
// server RPC stream. The server is a perf-only fixture entry, never a route
// interception or a production configuration switch.
import { inspect } from "node:util";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Config, Console, Effect, FileSystem } from "effect";
import type { Page } from "playwright";

import { browser } from "./browser.ts";
import { BUDGETS } from "./budgets.ts";
import { spawnServer } from "./child-process.ts";
import { failPerf, tryPerfPromise } from "./errors.ts";
import type { PerfError } from "./errors.ts";

const FIXTURE_ENTRY = path.resolve(import.meta.dirname, "fixture-server.ts");
const WEB_DIST = path.resolve(import.meta.dirname, "../web/dist");
const LOGIN = "perf@local";

const measureScroll = (
  page: Page
): Effect.Effect<
  {
    readonly fps: number;
    readonly movedFrames: number;
    readonly issue?: string;
  },
  PerfError
> =>
  tryPerfPromise(() =>
    // @effect-diagnostics-next-line asyncFunction:off -- runs in the browser
    page.evaluate(async () => {
      const viewport = document.querySelector<HTMLElement>(
        ".machines-wide .table-viewport"
      );
      if (viewport === null) {
        return {
          fps: 0,
          issue: "machines table viewport missing",
          movedFrames: 0,
        };
      }
      const started = performance.now();
      let last = started;
      let frames = 0;
      let movedFrames = 0;
      let direction = 1;
      let stalled = 0;
      await new Promise<void>((resolve) => {
        const tick = (now: number): void => {
          frames += 1;
          const before = viewport.scrollTop;
          const next = before + direction * 96;
          if (next >= viewport.scrollHeight - viewport.clientHeight) {
            direction = -1;
            viewport.scrollTop = viewport.scrollHeight - viewport.clientHeight;
          } else if (next <= 0) {
            direction = 1;
            viewport.scrollTop = 0;
          } else {
            viewport.scrollTop = next;
          }
          if (viewport.scrollTop === before) {
            stalled += 1;
          } else {
            movedFrames += 1;
            stalled = 0;
          }
          if (now - last > 100 && now - started > 250) {
            stalled += 1;
          }
          last = now;
          if (now - started >= 2000 || stalled >= 15) {
            resolve();
          } else {
            requestAnimationFrame(tick);
          }
        };
        requestAnimationFrame(tick);
      });
      return {
        fps: frames / ((performance.now() - started) / 1000),
        movedFrames,
      };
    })
  );

const run = Effect.gen(function* fps() {
  const fs = yield* FileSystem.FileSystem;
  const authDir = yield* fs.makeTempDirectoryScoped({
    prefix: "console-perf-auth-",
  });
  yield* fs.writeFileString(path.join(authDir, "users"), `perf=${LOGIN}\n`);
  const webDist = yield* Config.String("CONSOLE_WEB_DIST").pipe(
    Config.withDefault(WEB_DIST)
  );
  const server = yield* spawnServer(
    ["--experimental-strip-types", FIXTURE_ENTRY],
    {
      CONSOLE_AUTH_DIR: authDir,
      CONSOLE_PORT: "0",
      CONSOLE_TRUST_TAILNET_LOGIN: "true",
      CONSOLE_WEB_DIST: webDist,
    }
  );
  const port = yield* server.listening;
  const chrome = yield* browser;
  const context = yield* tryPerfPromise(() =>
    chrome.newContext({
      extraHTTPHeaders: { "tailscale-user-login": LOGIN },
      viewport: { height: 800, width: 1920 },
    })
  );
  const page = yield* tryPerfPromise(() => context.newPage());
  yield* tryPerfPromise(() => page.goto(`http://127.0.0.1:${port}/machines`));
  yield* tryPerfPromise(() =>
    page
      .locator(`.machines-summary[data-machine-count="${BUDGETS.tableRows}"]`)
      .waitFor({ state: "visible", timeout: 45_000 })
  );

  const before = yield* tryPerfPromise(() =>
    page.locator(".machines-wide .table-viewport").evaluate((element) => {
      if (!(element instanceof HTMLElement)) {
        return { issue: "table viewport is not an HTMLElement" };
      }
      const rows = element.querySelectorAll("tbody tr");
      return {
        clientHeight: element.clientHeight,
        first: rows[0]?.textContent?.trim() ?? "",
        renderedRows: rows.length,
        scrollHeight: element.scrollHeight,
      };
    })
  );
  if ("issue" in before) {
    return yield* failPerf(before.issue);
  }
  if (before.scrollHeight <= before.clientHeight) {
    return yield* failPerf(`table does not overflow: ${inspect(before)}`);
  }
  if (before.renderedRows >= BUDGETS.tableRows) {
    return yield* failPerf(
      `table is not virtualized: rendered ${before.renderedRows}`
    );
  }
  const viewport = page.locator(".machines-wide .table-viewport");
  yield* tryPerfPromise(() =>
    viewport.evaluate((element) => {
      if (element instanceof HTMLElement) {
        element.scrollTop = element.scrollHeight;
      }
    })
  );
  yield* tryPerfPromise(() =>
    page
      .getByRole("link", { name: `agent-${BUDGETS.tableRows - 1}` })
      .waitFor({ state: "attached", timeout: 15_000 })
  );
  const after = yield* tryPerfPromise(() =>
    viewport.evaluate((element) => {
      if (!(element instanceof HTMLElement)) {
        return { issue: "table viewport is not an HTMLElement" };
      }
      const rows = element.querySelectorAll("tbody tr");
      return {
        first: rows[0]?.textContent?.trim() ?? "",
        renderedRows: rows.length,
        scrollHeight: element.scrollHeight,
        scrollTop: element.scrollTop,
      };
    })
  );
  if ("issue" in after) {
    return yield* failPerf(after.issue);
  }
  if (before.first === after.first || after.scrollTop <= 0) {
    return yield* failPerf(
      `far scroll did not transition rows: ${inspect({ after, before })}`
    );
  }
  yield* tryPerfPromise(() =>
    viewport.evaluate((element) => {
      if (element instanceof HTMLElement) {
        element.scrollTop = 0;
      }
    })
  );
  yield* tryPerfPromise(() =>
    page
      .getByRole("link", { exact: true, name: "agent-0" })
      .waitFor({ state: "attached" })
  );
  yield* Effect.sleep("250 millis");
  const sample = yield* measureScroll(page).pipe(
    Effect.timeoutOrElse({
      duration: "5 seconds",
      orElse: () =>
        failPerf("scroll animation stalled before completing its sample"),
    })
  );
  if (sample.issue !== undefined) {
    return yield* failPerf(sample.issue);
  }
  yield* Console.log(
    `fps: ${sample.fps.toFixed(1)}; moved frames ${sample.movedFrames}; rows ${BUDGETS.tableRows}; rendered ${before.renderedRows}->${after.renderedRows}; viewport ${before.clientHeight}px of ${after.scrollHeight}px; floor ${BUDGETS.tableFpsFloor}`
  );
  if (
    sample.movedFrames < sample.fps * 1.5 ||
    sample.fps < BUDGETS.tableFpsFloor
  ) {
    return yield* failPerf(
      `scroll frame budget failed: ${sample.fps.toFixed(1)} FPS, ${sample.movedFrames} moving frames`
    );
  }
});

run.pipe(
  Effect.scoped,
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain
);
