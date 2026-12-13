// The 10k-row benchmark drives the production browser app through its real
// server RPC stream. The server is a perf-only fixture entry, never a route
// interception or a production configuration switch.
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { NodeRuntime } from "@effect/platform-node";
import { Config, Effect } from "effect";
import { chromium } from "playwright";
import type { Browser, Page } from "playwright";

import { BUDGETS } from "./budgets.ts";
import { listenPort, stopChild } from "./child-process.ts";
import type { FixtureChild } from "./child-process.ts";

const FIXTURE_ENTRY = path.resolve(import.meta.dirname, "fixture-server.ts");
const WEB_DIST = path.resolve(import.meta.dirname, "../web/dist");
const LOGIN = "perf@local";

const promise = <A>(run: () => Promise<A>): Effect.Effect<A, Error> =>
  Effect.tryPromise({
    catch: (error) =>
      error instanceof Error ? error : new Error(String(error)),
    try: run,
  });

const fail = (message: string) => Effect.fail(new Error(message));

const measureScroll = (
  page: Page
): Effect.Effect<
  {
    readonly fps: number;
    readonly movedFrames: number;
    readonly issue?: string;
  },
  Error
> =>
  promise(() =>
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

const run = Effect.gen(function* () {
  const authDir = yield* promise(() =>
    mkdtemp(path.join(os.tmpdir(), "console-perf-auth-"))
  );
  let child: FixtureChild | undefined;
  let browser: Browser | undefined;
  const work = Effect.gen(function* () {
    yield* promise(() =>
      writeFile(path.join(authDir, "users"), `perf=${LOGIN}\n`)
    );
    const webDist = yield* Config.String("CONSOLE_WEB_DIST").pipe(
      Config.withDefault(WEB_DIST)
    );
    child = spawn(
      process.execPath,
      ["--experimental-strip-types", FIXTURE_ENTRY],
      {
        env: {
          CONSOLE_AUTH_DIR: authDir,
          CONSOLE_PORT: "0",
          CONSOLE_TRUST_TAILNET_LOGIN: "true",
          CONSOLE_WEB_DIST: webDist,
        },
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
    const port = yield* listenPort(child);
    browser = yield* promise(() => chromium.launch());
    const context = yield* promise(() =>
      browser.newContext({
        extraHTTPHeaders: { "tailscale-user-login": LOGIN },
        viewport: { height: 800, width: 1920 },
      })
    );
    const page = yield* promise(() => context.newPage());
    yield* promise(() => page.goto(`http://127.0.0.1:${port}/machines`));
    yield* promise(() =>
      page.locator(".machines-summary").waitFor({ state: "visible" })
    );
    yield* promise(() =>
      page.waitForFunction(
        (count) =>
          document.querySelector(".machines-summary .stat-tile-number")
            ?.textContent === String(count),
        BUDGETS.tableRows,
        { timeout: 45_000 }
      )
    );

    const before = yield* promise(() =>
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
      return yield* fail(before.issue);
    }
    if (before.scrollHeight <= before.clientHeight) {
      return yield* fail(`table does not overflow: ${JSON.stringify(before)}`);
    }
    if (before.renderedRows >= BUDGETS.tableRows) {
      return yield* fail(
        `table is not virtualized: rendered ${before.renderedRows}`
      );
    }
    const viewport = page.locator(".machines-wide .table-viewport");
    yield* promise(() =>
      viewport.evaluate((element) => {
        if (element instanceof HTMLElement) {
          element.scrollTop = element.scrollHeight;
        }
      })
    );
    yield* promise(() =>
      page
        .getByRole("link", { name: `agent-${BUDGETS.tableRows - 1}` })
        .waitFor({ state: "attached", timeout: 15_000 })
    );
    const after = yield* promise(() =>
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
      return yield* fail(after.issue);
    }
    if (before.first === after.first || after.scrollTop <= 0) {
      return yield* fail(
        `far scroll did not transition rows: ${JSON.stringify({ after, before })}`
      );
    }
    yield* promise(() =>
      viewport.evaluate((element) => {
        if (element instanceof HTMLElement) {
          element.scrollTop = 0;
        }
      })
    );
    yield* promise(() =>
      page
        .getByRole("link", { exact: true, name: "agent-0" })
        .waitFor({ state: "attached" })
    );
    yield* Effect.sleep("250 millis");
    const sample = yield* Effect.race(
      measureScroll(page),
      Effect.sleep("5 seconds").pipe(
        Effect.andThen(
          fail("scroll animation stalled before completing its sample")
        )
      )
    );
    if (sample.issue !== undefined) {
      return yield* fail(sample.issue);
    }
    process.stdout.write(
      `fps: ${sample.fps.toFixed(1)}; moved frames ${sample.movedFrames}; rows ${BUDGETS.tableRows}; rendered ${before.renderedRows}->${after.renderedRows}; viewport ${before.clientHeight}px of ${after.scrollHeight}px; floor ${BUDGETS.tableFpsFloor}\n`
    );
    if (
      sample.movedFrames < sample.fps * 1.5 ||
      sample.fps < BUDGETS.tableFpsFloor
    ) {
      return yield* fail(
        `scroll frame budget failed: ${sample.fps.toFixed(1)} FPS, ${sample.movedFrames} moving frames`
      );
    }
  });
  const cleanup = Effect.suspend(() => {
    const removeAuth = promise(() =>
      rm(authDir, { force: true, recursive: true })
    );
    const stopServer =
      child === undefined
        ? removeAuth
        : stopChild(child).pipe(Effect.ensuring(removeAuth));
    return browser === undefined
      ? stopServer
      : promise(() => browser.close()).pipe(Effect.ensuring(stopServer));
  });
  yield* work.pipe(Effect.ensuring(cleanup));
});

NodeRuntime.runMain(run);
