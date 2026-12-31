import path from "node:path";
// Smoke the standalone server locally against synthetic Kubernetes and metrics APIs.
import { inspect } from "node:util";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, FileSystem } from "effect";

import { captureAssets, reportAssets } from "./browser-assets.ts";
import { browser } from "./browser.ts";
import { spawnProductionServer } from "./child-process.ts";
import { decodeBundleManifest } from "./decode.ts";
import { failPerf, tryPerfPromise } from "./errors.ts";
import { upstream } from "./production-upstream.ts";

const WEB_DIST = path.resolve(import.meta.dirname, "../web/dist");
const LOGIN = "perf@local";

const run = Effect.gen(function* smoke() {
  const fs = yield* FileSystem.FileSystem;
  const authDir = yield* fs.makeTempDirectoryScoped({
    prefix: "console-prod-auth-",
  });
  yield* fs.writeFileString(path.join(authDir, "users"), `perf=${LOGIN}\n`);
  const api = yield* upstream;
  const startupStartedAt = performance.now();
  const server = yield* spawnProductionServer({
    CONSOLE_AUTH_DIR: authDir,
    CONSOLE_K8S_BASE: `http://127.0.0.1:${api.port}`,
    CONSOLE_PORT: "0",
    CONSOLE_TRUST_TAILNET_LOGIN: "true",
    CONSOLE_WEB_DIST: WEB_DIST,
    VICTORIA_METRICS_BASE: `http://127.0.0.1:${api.port}`,
  });
  const port = yield* server.listening;
  yield* Console.log(
    `production startup: listener ready in ${(performance.now() - startupStartedAt).toFixed(1)} ms (20,000 ms smoke deadline; no latency budget)`
  );

  const origin = `http://127.0.0.1:${port}`;
  const externalRequests: string[] = [];
  yield* Effect.scoped(
    Effect.gen(function* browse() {
      const chrome = yield* browser;
      const context = yield* tryPerfPromise(() =>
        chrome.newContext({
          extraHTTPHeaders: { "tailscale-user-login": LOGIN },
          viewport: { height: 800, width: 1920 },
        })
      );
      yield* tryPerfPromise(() =>
        context.route("**/*", (route) => {
          if (new URL(route.request().url()).origin !== origin) {
            externalRequests.push(route.request().url());
            return route.abort();
          }
          return route.continue();
        })
      );
      const page = yield* tryPerfPromise(() => context.newPage());
      const cdp = yield* tryPerfPromise(() => context.newCDPSession(page));
      yield* tryPerfPromise(() => cdp.send("Network.enable"));
      yield* tryPerfPromise(() =>
        cdp.send("Network.setCacheDisabled", { cacheDisabled: true })
      );
      yield* tryPerfPromise(() => cdp.send("Network.clearBrowserCache"));
      yield* tryPerfPromise(() => page.goto(`${origin}/machines`));
      yield* tryPerfPromise(() =>
        page
          .locator('.machines-summary[data-machine-count="0"]')
          .waitFor({ state: "visible", timeout: 20_000 })
      );
      yield* tryPerfPromise(() => page.evaluate(() => document.fonts.ready));
      const initialAssets = yield* tryPerfPromise(() => captureAssets(page));
      if (
        initialAssets.requests === 0 ||
        initialAssets.javascriptRequests === 0 ||
        initialAssets.compressedBodyBytes === 0
      ) {
        return yield* failPerf(
          `cold production navigation recorded no transferred assets: ${inspect(initialAssets)}`
        );
      }

      const manifest = yield* decodeBundleManifest(
        yield* fs.readFileString(path.join(WEB_DIST, ".vite/manifest.json"))
      );
      if (manifest["src/gallery/route.ts"] !== undefined) {
        return yield* failPerf("production manifest ships the Gallery route");
      }
      const issuesChunk = manifest["src/issues/issues-page.ts"]?.file;
      if (issuesChunk === undefined) {
        return yield* failPerf("production manifest has no Issues page chunk");
      }
      const issuesChunkUrl = new URL(issuesChunk, `${origin}/`).href;
      if (initialAssets.urls.includes(issuesChunkUrl)) {
        return yield* failPerf(
          "Issues JavaScript loaded during the cold /machines navigation"
        );
      }

      yield* tryPerfPromise(() =>
        page.evaluate(() => performance.clearResourceTimings())
      );
      yield* tryPerfPromise(() => page.goto(`${origin}/issues`));
      yield* tryPerfPromise(() =>
        page
          .getByRole("heading", { exact: true, name: "Issues" })
          .waitFor({ state: "visible" })
      );
      yield* tryPerfPromise(() => page.evaluate(() => document.fonts.ready));
      const issuesAssets = yield* tryPerfPromise(() => captureAssets(page));
      if (
        !issuesAssets.urls.includes(issuesChunkUrl) ||
        issuesAssets.compressedBodyBytes === 0
      ) {
        return yield* failPerf(
          `visiting Issues did not transfer its lazy chunk: ${inspect(issuesAssets)}`
        );
      }
      if (externalRequests.length > 0) {
        return yield* failPerf(
          `production browser attempted external requests: ${externalRequests.join(", ")}`
        );
      }

      yield* reportAssets("cold /machines", initialAssets);
      yield* reportAssets("first /issues visit", issuesAssets);
      yield* Console.log(
        "production smoke: standalone server served authenticated same-origin RPC and synthetic K8s/metrics; Issues JavaScript stayed lazy until visited"
      );
      yield* tryPerfPromise(() => cdp.detach());
    })
  );

  const stopped = yield* server.stop();
  if (stopped._tag !== "Exited") {
    return yield* failPerf("production server did not exit after SIGTERM");
  }
  yield* Console.log(`production smoke: SIGTERM exit code ${stopped.code}`);
});

run.pipe(
  Effect.scoped,
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain
);
