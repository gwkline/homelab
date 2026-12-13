// Smoke the locally bundled production entry without Docker or cluster access.
// Its Kubernetes and metrics URLs resolve only to this process's synthetic APIs.
import { spawn } from "node:child_process";
import type { ChildProcessByStdio } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { Server, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";

import { NodeRuntime } from "@effect/platform-node";
import { Effect } from "effect";
import { chromium } from "playwright";

const SERVER_ENTRY = path.resolve(
  import.meta.dirname,
  "../server/dist/main.mjs"
);
const WEB_DIST = path.resolve(import.meta.dirname, "../web/dist");
const LOGIN = "perf@local";
type Child = ChildProcessByStdio<null, Readable, Readable>;

const send = (response: ServerResponse, body: unknown) => {
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
};

const makeUpstream = (): Server =>
  createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://fixture");
    if (url.pathname === "/api/v1/nodes" || url.pathname === "/api/v1/pods") {
      if (url.searchParams.has("watch")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.write("");
        return;
      }
      send(response, { items: [], metadata: { resourceVersion: "1" } });
      return;
    }
    if (url.pathname === "/api/v1/query") {
      send(response, {
        data: { result: [], resultType: "vector" },
        status: "success",
      });
      return;
    }
    if (url.pathname === "/api/v1/query_range") {
      send(response, {
        data: { result: [], resultType: "matrix" },
        status: "success",
      });
      return;
    }
    response.writeHead(404);
    response.end();
  });

const listen = (upstream: Server): Promise<number | null> =>
  new Promise((resolve) => {
    upstream.listen(0, "127.0.0.1", () => {
      const address = upstream.address();
      resolve(
        address === null || typeof address === "string" ? null : address.port
      );
    });
    upstream.once("error", () => resolve(null));
  });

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
      CONSOLE_PORT: "0",
      CONSOLE_TRUST_TAILNET_LOGIN: "true",
      CONSOLE_WEB_DIST: WEB_DIST,
      PANEL_K8S_BASE: `http://127.0.0.1:${apiPort}`,
      VICTORIA_METRICS_BASE: `http://127.0.0.1:${apiPort}`,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  getChild(child);
  const portResult = await Promise.race([
    waitForPort(child),
    delay(20_000).then(() => ({ error: "production server never listened" })),
  ]);
  if (portResult.port === undefined) {
    process.stderr.write(`${portResult.error ?? "production server failed"}\n`);
    process.exitCode = 1;
    return;
  }

  const browser = await chromium.launch();
  getBrowser(browser);
  const page = await browser.newPage({
    extraHTTPHeaders: { "tailscale-user-login": LOGIN },
    viewport: { height: 800, width: 1920 },
  });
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
  process.stdout.write(
    "production smoke: bundled server served the app, authenticated same-origin RPC, and folded synthetic K8s/metrics responses\n"
  );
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
  Effect.tryPromise({
    catch: (error) =>
      error instanceof Error ? error : new Error(String(error)),
    try: () => mkdtemp(path.join(os.tmpdir(), "console-prod-auth-")),
  }),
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
    Effect.tryPromise({
      catch: (error) =>
        error instanceof Error ? error : new Error(String(error)),
      try: () => rm(authDir, { force: true, recursive: true }),
    })
);

NodeRuntime.runMain(run);
