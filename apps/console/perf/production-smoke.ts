// Smoke the bundled server locally against synthetic Kubernetes and metrics APIs.
import { spawn } from "node:child_process";
import type { ChildProcessByStdio } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import os from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";

import { NodeRuntime } from "@effect/platform-node";
import { Effect } from "effect";
import { chromium } from "playwright";

import { captureAssets, reportAssets } from "./browser-assets.ts";
import { decodeBundleManifestSync } from "./decode.ts";
import { tryPerfPromise } from "./errors.ts";
import { listen, makeUpstream } from "./production-upstream.ts";

const SERVER_ENTRY = path.resolve(
  import.meta.dirname,
  "../server/dist/main.mjs"
);
const WEB_DIST = path.resolve(import.meta.dirname, "../web/dist");
const LOGIN = "perf@local";
type Child = ChildProcessByStdio<null, Readable, Readable>;

const failSmoke = (message: string) => {
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
};

const waitForPort = (
  child: Child
): Promise<{ port?: number; error?: string }> =>
  new Promise((resolve) => {
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf-8");
      const port = /istening on http:\/\/\[::\]:(?<port>\d+)/u.exec(output)
        ?.groups?.port;
      if (port !== undefined) {
        resolve({ port: Number(port) });
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf-8");
    });
    child.once("exit", (code) => {
      resolve({ error: `production server exited (${code}): ${output}` });
    });
  });

const runBody = async (
  authDir: string,
  upstream: Server,
  getChild: (child: Child | null) => void,
  getBrowser: (
    browser: Awaited<ReturnType<typeof chromium.launch>> | null
  ) => void
): Promise<void> => {
  await writeFile(path.join(authDir, "users"), `perf=${LOGIN}\n`);
  const apiPort = await listen(upstream);
  if (apiPort === null) {
    process.stderr.write("synthetic API did not bind a TCP port\n");
    process.exitCode = 1;
    return;
  }
  const child = spawn(process.execPath, [SERVER_ENTRY], {
    env: {
      CONSOLE_AUTH_DIR: authDir,
      CONSOLE_K8S_BASE: `http://127.0.0.1:${apiPort}`,
      CONSOLE_PORT: "0",
      CONSOLE_TRUST_TAILNET_LOGIN: "true",
      CONSOLE_WEB_DIST: WEB_DIST,
      VICTORIA_METRICS_BASE: `http://127.0.0.1:${apiPort}`,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  getChild(child);
  const startupStartedAt = performance.now();
  const portResult = await Promise.race([
    waitForPort(child),
    delay(20_000).then(() => ({ error: "production server never listened" })),
  ]);
  if (portResult.port === undefined) {
    process.stderr.write(`${portResult.error ?? "production server failed"}\n`);
    process.exitCode = 1;
    return;
  }
  process.stdout.write(
    `production startup: listener ready in ${(performance.now() - startupStartedAt).toFixed(1)} ms (20,000 ms smoke deadline; no latency budget)\n`
  );

  const browser = await chromium.launch();
  getBrowser(browser);
  const context = await browser.newContext({
    extraHTTPHeaders: { "tailscale-user-login": LOGIN },
    viewport: { height: 800, width: 1920 },
  });
  const origin = `http://127.0.0.1:${portResult.port}`;
  const externalRequests: string[] = [];
  await context.route("**/*", async (route) => {
    if (new URL(route.request().url()).origin !== origin) {
      externalRequests.push(route.request().url());
      await route.abort();
      return;
    }
    await route.continue();
  });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  await cdp.send("Network.clearBrowserCache");
  await page.goto(`http://127.0.0.1:${portResult.port}/machines`);
  await page.locator(".machines-summary").waitFor({
    state: "visible",
    timeout: 20_000,
  });
  await page.waitForFunction(
    () =>
      document.querySelector(".machines-summary .stat-tile-number")
        ?.textContent === "0",
    undefined,
    { timeout: 20_000 }
  );
  await page.evaluate(() => document.fonts.ready);
  const initialAssets = await captureAssets(page);
  if (
    initialAssets.requests === 0 ||
    initialAssets.javascriptRequests === 0 ||
    initialAssets.compressedBodyBytes === 0
  ) {
    failSmoke(
      `cold production navigation recorded no transferred assets: ${JSON.stringify(initialAssets)}`
    );
    return;
  }

  const manifestText = await readFile(
    path.join(WEB_DIST, ".vite/manifest.json"),
    "utf-8"
  );
  const manifest = decodeBundleManifestSync(manifestText);
  const galleryChunk = manifest["src/gallery/route.ts"]?.file;
  if (galleryChunk === undefined) {
    failSmoke("production manifest has no Gallery route chunk");
    return;
  }
  const galleryChunkUrl = new URL(
    galleryChunk,
    `http://127.0.0.1:${portResult.port}/`
  ).href;
  if (initialAssets.urls.includes(galleryChunkUrl)) {
    failSmoke("Gallery JavaScript loaded during the cold /machines navigation");
    return;
  }

  await page.evaluate(() => performance.clearResourceTimings());
  await page.goto(`http://127.0.0.1:${portResult.port}/gallery`);
  await page
    .getByRole("heading", { name: "Design gallery" })
    .waitFor({ state: "visible" });
  await page.evaluate(() => document.fonts.ready);
  const galleryAssets = await captureAssets(page);
  if (
    !galleryAssets.urls.includes(galleryChunkUrl) ||
    galleryAssets.compressedBodyBytes === 0
  ) {
    failSmoke(
      `visiting Gallery did not transfer its lazy chunk: ${JSON.stringify(galleryAssets)}`
    );
    return;
  }
  if (externalRequests.length > 0) {
    failSmoke(
      `production browser attempted external requests: ${externalRequests.join(", ")}`
    );
    return;
  }

  reportAssets("cold /machines", initialAssets);
  reportAssets("first /gallery visit", galleryAssets);
  process.stdout.write(
    "production smoke: bundled server served authenticated same-origin RPC and synthetic K8s/metrics; Gallery JavaScript stayed lazy until visited\n"
  );
  await cdp.detach();
  await browser.close();
  getBrowser(null);

  const exit = new Promise<number | null>((resolve) => {
    child.once("exit", (code) => resolve(code));
  });
  child.kill("SIGTERM");
  const code = await Promise.race([
    exit,
    delay(12_000).then(() => {
      child.kill("SIGKILL");
      return null;
    }),
  ]);
  if (code === null) {
    process.stderr.write("production server did not exit after SIGTERM\n");
    process.exitCode = 1;
  } else {
    process.stdout.write(`production smoke: SIGTERM exit code ${code}\n`);
  }
};

const run = Effect.acquireUseRelease(
  tryPerfPromise(() => mkdtemp(path.join(os.tmpdir(), "console-prod-auth-"))),
  (authDir) => {
    const upstream = makeUpstream();
    let child: Child | null = null;
    let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
    return Effect.promise(() =>
      runBody(
        authDir,
        upstream,
        (value) => (child = value),
        (value) => (browser = value)
      )
    ).pipe(
      Effect.ensuring(
        Effect.promise(async () => {
          if (browser !== null) {
            await browser.close();
          }
          if (child !== null && child.exitCode === null) {
            child.kill("SIGTERM");
            await Promise.race([
              new Promise<void>((resolve) => {
                child?.once("exit", () => resolve());
              }),
              delay(12_000).then(() => {
                child?.kill("SIGKILL");
              }),
            ]);
          }
          upstream.closeAllConnections();
          await new Promise<void>((resolve) => {
            upstream.close(() => {
              resolve();
            });
          });
        })
      )
    );
  },
  (authDir) =>
    tryPerfPromise(() => rm(authDir, { force: true, recursive: true }))
);

NodeRuntime.runMain(run);
