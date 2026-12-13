import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// SP-18: one command regenerates every screenshot deterministically.
// Boots the assembled console server (the fixture boundaries, the
// static serving) on an ephemeral port, drives the real app in
// Chromium at three widths in both themes, writes the matrix under
// docs/screens/console/shots/, and fails on any axe violation —
// accessibility is part of the screenshot's contract, not a garnish.
import { AxeBuilder } from "@axe-core/playwright";
import { NodeRuntime } from "@effect/platform-node";
import { Config, ConfigProvider, Effect } from "effect";
import { chromium } from "playwright";

// Paths resolve from this harness's own module, so the command runs
// from the repo root or the app folder with the same result.
const APP_ROOT = path.resolve(import.meta.dirname, "../..");
const REPO_ROOT = path.resolve(APP_ROOT, "../..");
const DEV_ENTRY = path.join(APP_ROOT, "server/src/dev.ts");
const WEB_DIST = path.join(APP_ROOT, "web/dist");
const DEFAULT_OUT_DIR = path.join(REPO_ROOT, "docs/screens/console/shots");
const OVERVIEW_ROUTE = "/";
const MACHINES_ROUTE = "/machines";
// The fixture world's named machine: the detail page's shot uses the
// node every scenario keeps, so the archive shows the reference
// slice's second half too.
const MACHINE_ROUTE = "/machines/server";
const GALLERY_ROUTE = "/gallery";
const THEME_KEY = "console.theme";
// slop: the screenshot harness's own opt-in mode is a process entrypoint setting
const OVERVIEW_ONLY = process.env.CONSOLE_SHOTS_OVERVIEW_ONLY === "true";
const WIDTHS = [320, 390, 1280, 1920] as const;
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
          CONSOLE_PORT: "0",
          CONSOLE_SHOTS_NOW: "2026-12-10T11:00:00Z",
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
  await page.locator(selector).first().waitFor({
    state: "visible",
    timeout: 10_000,
  });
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
    for (const theme of THEMES) {
      const context = await browser.newContext({
        extraHTTPHeaders: { "tailscale-user-login": "fixture@example.test" },
      });
      await context.addInitScript(
        ([key, value]) => {
          window.localStorage.setItem(key, value);
        },
        [THEME_KEY, theme]
      );
      const page = await context.newPage();
      // Every capture runs with motion reduced: the repo's own
      // contract is that every animation turns off under
      // prefers-reduced-motion, so this both freezes the frame for a
      // byte-deterministic screenshot and mechanically enforces that
      // contract — an animation without its off-switch shows up here
      // as regeneration churn.
      await page.emulateMedia({ reducedMotion: "reduce" });
      for (const width of WIDTHS) {
        await page.setViewportSize({ height: 800, width });
        for (const [name, route, ready] of [
          ["overview", OVERVIEW_ROUTE, ".capacity-card:visible"],
          ["machines", MACHINES_ROUTE, ".machines-results:visible"],
          ["machine", MACHINE_ROUTE, '[aria-label="Conditions for server"]'],
          ["gallery", GALLERY_ROUTE, '[aria-label="Design gallery"]'],
        ] as const) {
          if (OVERVIEW_ONLY && name !== "overview") {
            continue;
          }
          await page.goto(`http://127.0.0.1:${server.port}${route}`);
          // The page must answer before a screenshot is honest: a
          // connecting page is a state, not the one we archive.
          await waitForText(page, ready);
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
          // The app scrolls inside the viewport; expand that scroll container for evidence.
          await page.addStyleTag({
            content:
              ".shell, .main-col { height: auto !important; overflow: visible !important; } .main { overflow: visible !important; }",
          });
          const file = `${outDir}/${theme}-${width}-${name}.png`;
          await page.screenshot({ fullPage: true, path: file });
          process.stdout.write(`shot ${file}\n`);
          const results = await new AxeBuilder({ page }).analyze();
          for (const violation of results.violations) {
            violations.push(`${file}: ${violation.id} — ${violation.help}`);
          }
        }
      }
      await context.close();
    }
  } finally {
    await browser.close();
    await server.close();
  }
  if (violations.length > 0) {
    for (const violation of violations) {
      process.stderr.write(`axe ${violation}\n`);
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
