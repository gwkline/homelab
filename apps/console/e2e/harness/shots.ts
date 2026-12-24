import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { AxeBuilder } from "@axe-core/playwright";
import { NodeRuntime } from "@effect/platform-node";
import { Config, ConfigProvider, Effect } from "effect";
import { chromium } from "playwright";

import { baseline, reconnectingPods, reveal } from "./baseline.ts";

// Paths resolve from this harness's own module, so the command runs
// from the repo root or the app folder with the same result.
const APP_ROOT = path.resolve(import.meta.dirname, "../..");
const REPO_ROOT = path.resolve(APP_ROOT, "../..");
const DEV_ENTRY = path.join(APP_ROOT, "server/src/dev.ts");
const WEB_DIST = path.join(APP_ROOT, "web/dist");
// slop: the archive entry point selects the full review matrix explicitly
const review = process.env.CONSOLE_SHOTS_BASELINE === "true";
// slop: final review uses the fixture matrix at all supported widths.
const finalReview = process.env.CONSOLE_SHOTS_REVIEW === "true";
const matrix = review || finalReview;
const standardDir = review ? "baseline" : "shots";
const DEFAULT_OUT_DIR = path.join(
  REPO_ROOT,
  "docs/screens/console",
  finalReview ? "review" : standardDir
);
const archive = [
  ["overview", "/", ".capacity-card:visible"],
  ["machines", "/machines", ".machines-results:visible"],
  ["machine", "/machines/server", '[aria-label="Conditions for server"]'],
  ["gallery", "/gallery", '[aria-label="Design gallery"]'],
] as const;
const instant = "2026-12-10T11:00:00Z";
const THEME_KEY = "console.theme";
// slop: the screenshot harness's own opt-in mode is a process entrypoint setting
const OVERVIEW_ONLY = process.env.CONSOLE_SHOTS_OVERVIEW_ONLY === "true";
const widths = review && !finalReview ? [390, 1280] : [320, 390, 1280, 1920];
const THEMES = ["dark", "light"] as const;

// The console server serving the built web app from web/dist. The
// promise wrappers are the child-process boundary: node:child_process
// is callback-shaped, and the wrapped resource is closed by hand at
// the end of the run.
const startServer = (): Promise<{
  readonly close: () => Promise<void>;
  readonly port: number;
}> =>
  new Promise((resolve, reject) => {
    const authDir = mkdtempSync(path.join(tmpdir(), "console-shots-"));
    writeFileSync(
      path.join(authDir, "users"),
      "fixture=fixture@example.test\n"
    );
    const child = spawn(
      process.execPath,
      ["--experimental-strip-types", DEV_ENTRY],
      {
        env: {
          // The child's own env is the spawn boundary's contract;
          // this harness is an entry point, not a Config consumer.
          // The archive's pinned instant: the fold's "as of" stamps
          // and the polls' windows freeze here, so two slow runs
          // cannot straddle a minute and churn the bytes — a
          // constant, like every other fixture fact.
          // slop: the spawn env is this entry point's own wiring
          ...process.env,
          CONSOLE_AUTH_DIR: authDir,
          CONSOLE_FIXTURE_LOCAL_DISK: String(matrix),
          CONSOLE_PORT: "0",
          CONSOLE_SHOTS_NOW: instant,
          CONSOLE_TRUST_TAILNET_LOGIN: "true",
          CONSOLE_WEB_DIST: WEB_DIST,
        },
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
    let output = "";
    const started = (chunk: string) => {
      output += chunk;
      const match = /istening on http:\/\/\[::\]:(?<port>\d+)/u.exec(output)
        ?.groups?.port;
      if (match !== undefined) {
        child.stdout?.off("data", started);
        resolve({
          close: () =>
            new Promise<void>((done) => {
              child.on("exit", () => {
                rmSync(authDir, { force: true, recursive: true });
                done();
              });
              child.kill("SIGTERM");
            }),
          port: Number(match),
        });
      }
    };
    child.stdout?.on("data", started);
    child.once("error", reject);
    // slop: a plain watchdog over the callback-shaped spawn boundary
    setTimeout(
      () => reject(new Error(`server never listened: ${output}`)),
      15_000
    );
  });

const waitForText = async (
  page: Awaited<
    ReturnType<Awaited<ReturnType<typeof chromium.launch>>["newContext"]>
  >["page"],
  selector: string
): Promise<void> => {
  await page.locator(selector).filter({ visible: true }).first().waitFor({
    state: "visible",
    timeout: 10_000,
  });
};

const checkLayout = (expectedTheme: string) => {
  const issues: string[] = [];
  const main = document.querySelector("#main");
  if (!main || main.querySelectorAll("h1").length !== 1) {
    issues.push("expected one page title");
  }
  if (document.documentElement.dataset.theme !== expectedTheme) {
    issues.push("incorrect theme");
  }
  for (const element of [document.documentElement, main]) {
    if (element && element.scrollWidth > element.clientWidth) {
      issues.push(
        `${element.tagName} overflow ${element.scrollWidth - element.clientWidth}`
      );
    }
  }
  return issues;
};

const run = async (outDir: string): Promise<void> => {
  mkdirSync(outDir, { recursive: true });
  const server = await startServer();
  const browser = await chromium.launch();
  const violations: string[] = [];
  // The run's cleanup boundary: the server and browser close even when
  // a shot fails.
  // slop: the cleanup boundary, not a failure flow
  try {
    await Promise.all(
      THEMES.map(async (theme) => {
        const context = await browser.newContext({
          extraHTTPHeaders: { "tailscale-user-login": "fixture@example.test" },
          locale: "en-US",
          reducedMotion: "reduce",
          timezoneId: "UTC",
        });
        await context.addInitScript(
          ([key, value]) => {
            window.localStorage.setItem(key, value);
          },
          [THEME_KEY, theme]
        );

        for (const width of widths) {
          for (const [name, route, ready] of matrix ? baseline : archive) {
            if (!finalReview && OVERVIEW_ONLY && name !== "overview") {
              continue;
            }
            const page = await context.newPage();
            page.setDefaultTimeout(10_000);
            await page.setViewportSize({ height: 800, width });
            await page.clock.setFixedTime(new Date(instant));
            if (name === "disconnected") {
              await reconnectingPods(page);
            }
            process.stdout.write(`opening ${name} (${theme} ${width})\n`);
            await page.goto(`http://127.0.0.1:${server.port}${route}`);
            // The page must answer before a screenshot is honest: a
            // connecting page is a state, not the one we archive.
            await waitForText(page, ready);
            await reveal(page, name);
            // Keep a click from highlighting the control that replaces it.
            await page.mouse.move(0, 0);

            // The capture must also be deterministic: the self-hosted
            // woff2 faces swap in asynchronously, and a screenshot taken
            // mid-swap rasterises fallback glyphs — different bytes on
            // every run. Fonts ready, then two frames so the swapped
            // text has painted, THEN the shot.
            await page.evaluate(async () => {
              await document.fonts.ready;
              await new Promise<void>((resolve) => {
                // slop: in-page paint settle, one frame is the page's own
                // primitive and Effect does not exist inside the browser
                requestAnimationFrame(() => {
                  requestAnimationFrame(() => {
                    resolve();
                  });
                });
              });
            });
            const file = `${outDir}/${theme}-${width}-${name}.png`;
            if (finalReview) {
              const problems = await page.evaluate(checkLayout, theme);
              violations.push(
                ...problems.map((problem) => `${file}: ${problem}`)
              );
            }
            const results = await new AxeBuilder({ page }).analyze();
            // The app scrolls inside the viewport; expand that scroll container for evidence.
            await page.addStyleTag({
              content:
                ".shell, .main-col { height: auto !important; overflow: visible !important; } .main { overflow: visible !important; }",
            });
            await page.screenshot({ fullPage: true, path: file });
            process.stdout.write(`shot ${file}\n`);
            await page.close();
            for (const violation of results.violations) {
              violations.push(`${file}: ${violation.id} — ${violation.help}`);
            }
          }
        }
        await context.close();
      })
    );
  } finally {
    await browser.close();
    await server.close();
  }
  if (violations.length > 0) {
    for (const violation of violations) {
      process.stderr.write(`review ${violation}\n`);
    }
    process.exit(1);
  }
  // The harness's report to the human running it.
  process.stdout.write(
    `shots: every width in both themes, no axe violations\n`
  );
};

const shots = Config.String("CONSOLE_SHOTS_DIR")
  .pipe(Config.withDefault(DEFAULT_OUT_DIR))
  .pipe(Effect.flatMap((outDir) => Effect.promise(() => run(outDir))));

NodeRuntime.runMain(
  Effect.provideService(
    shots,
    ConfigProvider.ConfigProvider,
    ConfigProvider.fromEnv()
  )
);
