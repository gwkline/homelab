// Verify SIGTERM while the production browser holds an authenticated RPC stream.
import { chromium } from "playwright";

import { boot, raceDeadline } from "./production-lifecycle.ts";

const LOGIN = "perf@local";

const shutdownWithRpcOpen = async () => {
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
    // slop: bound the real WebSocket handshake assertion
    const timer = setTimeout(
      () => reject(new Error("RPC WebSocket did not open")),
      5000
    );
    cdp.on("Network.webSocketCreated", ({ requestId, url }) => {
      if (url.endsWith("/rpc")) {
        rpcIds.add(requestId);
      }
    });
    cdp.on("Network.webSocketHandshakeResponseReceived", (event) => {
      if (!rpcIds.has(event.requestId)) {
        return;
      }
      clearTimeout(timer);
      if (event.response.status === 101) {
        resolve();
      } else {
        reject(
          new Error(`RPC WebSocket handshake status ${event.response.status}`)
        );
      }
    });
  });
  await page.goto(`http://127.0.0.1:${instance.port}/machines`);
  await page.locator(".machines-summary").waitFor({ state: "visible" });
  await opened;
  const exit = new Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
  }>((resolve) => {
    instance.child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  const started = performance.now();
  instance.child.kill("SIGTERM");
  const result = await raceDeadline(exit, 12_000);
  if (result === null) {
    await browser.close();
    await instance.close();
    // slop: kill is cleanup only after the bounded shutdown assertion fails
    throw new Error(
      "server failed to exit with an authenticated RPC stream open within 12,000 ms; SIGKILL cleanup followed"
    );
  }
  const elapsedMs = performance.now() - started;
  await cdp.detach();
  await browser.close();
  await instance.close();
  return { elapsedMs, ...result };
};

export { shutdownWithRpcOpen };
