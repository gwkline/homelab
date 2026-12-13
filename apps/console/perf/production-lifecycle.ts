// Process-level reliability checks against the bundled production entry.
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { chromium } from "playwright";

import { BUDGETS } from "./budgets.ts";
import { listen, makeUpstream } from "./production-upstream.ts";

const ENTRY = path.resolve(import.meta.dirname, "../server/dist/main.mjs");
const WEB = path.resolve(import.meta.dirname, "../web/dist");
const LOGIN = "perf@local";
const samples = 5;

const boot = async ({ allowlist = true }: { allowlist?: boolean } = {}) => {
  const authDir = await mkdtemp(path.join(os.tmpdir(), "console-life-auth-"));
  const upstream = makeUpstream();
  const upstreamPort = await listen(upstream);
  if (upstreamPort === null)
    throw new Error("fixture upstream failed to listen");
  if (allowlist)
    await writeFile(path.join(authDir, "users"), `perf=${LOGIN}\n`);
  const child = spawn(process.execPath, [ENTRY], {
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: os.tmpdir(),
      NODE_ENV: "production",
      CONSOLE_AUTH_DIR: authDir,
      CONSOLE_PORT: "0",
      CONSOLE_TRUST_TAILNET_LOGIN: "true",
      CONSOLE_WEB_DIST: WEB,
      PANEL_K8S_BASE: `http://127.0.0.1:${upstreamPort}`,
      VICTORIA_METRICS_BASE: `http://127.0.0.1:${upstreamPort}`,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
  let exitPromise: Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
  }> = new Promise((resolve) =>
    child.once("exit", (code, signal) => resolve({ code, signal })),
  );
  const close = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      await Promise.race([exitPromise, delay(5_000)]);
      if (child.exitCode === null && child.signalCode === null)
        child.kill("SIGKILL");
      await exitPromise;
    }
    upstream.closeAllConnections();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
    await rm(authDir, { recursive: true, force: true });
  };
  try {
    const started = performance.now();
    let port: number | undefined;
    while (performance.now() - started < 20_000) {
      const match = /istening on http:\/\/\[::\]:(?<port>\d+)/u.exec(output);
      if (match?.groups?.port) port = Number(match.groups.port);
      if (port !== undefined) {
        try {
          const response = await fetch(`http://127.0.0.1:${port}/readyz`);
          const body = await response.text();
          if (response.status === 200 && body.startsWith("ok machines=")) {
            return {
              child,
              close,
              elapsedMs: performance.now() - started,
              port,
              output,
            };
          }
        } catch {
          // The listener can precede route readiness; poll until ready or deadline.
        }
      }
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Error(`server exited before readiness: ${output}`);
      }
      await delay(20);
    }
    throw new Error(`server did not reach /readyz within 20s: ${output}`);
  } catch (error) {
    await close();
    throw error;
  }
};

const record = async (markdown: string) => {
  process.stdout.write(`${markdown}\n`);
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (summaryPath) {
    const { appendFile } = await import("node:fs/promises");
    await appendFile(summaryPath, `${markdown}\n`);
  }
};

const coldBoots = async () => {
  const values: number[] = [];
  for (let index = 0; index < samples; index += 1) {
    const instance = await boot();
    values.push(instance.elapsedMs);
    await instance.close();
  }
  const max = Math.max(...values);
  await record(
    `### Console cold production readiness\n\nSamples: ${values.map((n) => `${n.toFixed(1)} ms`).join(", ")}\n\nMaximum: ${max.toFixed(1)} ms; latency bound: ${BUDGETS.productionReadyMs} ms; separate 20,000 ms harness liveness deadline.\n`,
  );
  if (max > BUDGETS.productionReadyMs) {
    throw new Error(
      `cold production readiness exceeded ${BUDGETS.productionReadyMs} ms: ${max.toFixed(1)} ms`,
    );
  }
  return { samples: values, max };
};

export { boot, coldBoots };

export const shutdownWithRpcOpen = async () => {
  const instance = await boot();
  const browser = await chromium.launch();
  const context = await browser.newContext({
    extraHTTPHeaders: { "tailscale-user-login": LOGIN },
  });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  const rpcIds = new Set<string>();
  const opened = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("RPC WebSocket did not open")),
      5_000,
    );
    cdp.on("Network.webSocketCreated", ({ requestId, url }) => {
      if (url.endsWith("/rpc")) rpcIds.add(requestId);
    });
    cdp.on("Network.webSocketHandshakeResponseReceived", (event) => {
      if (!rpcIds.has(event.requestId)) return;
      clearTimeout(timer);
      if (event.response.status === 101) resolve();
      else
        reject(
          new Error(`RPC WebSocket handshake status ${event.response.status}`),
        );
    });
  });
  await page.goto(`http://127.0.0.1:${instance.port}/machines`);
  await page.locator(".machines-summary").waitFor({ state: "visible" });
  await opened;
  const exit = new Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
  }>((resolve) =>
    instance.child.once("exit", (code, signal) => resolve({ code, signal })),
  );
  const started = performance.now();
  instance.child.kill("SIGTERM");
  const result = await Promise.race([exit, delay(12_000).then(() => null)]);
  if (result === null) {
    await browser.close();
    await instance.close();
    throw new Error(
      "server failed to exit with an authenticated RPC stream open within 12,000 ms; SIGKILL cleanup followed",
    );
  }
  const elapsedMs = performance.now() - started;
  await cdp.detach();
  await browser.close();
  await instance.close();
  return { elapsedMs, ...result };
};
