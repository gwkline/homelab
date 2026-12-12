// The 10k-row table frame-rate benchmark (SP-24): the real machines
// page driven through the real wire — the nodes list intercepted with
// ten thousand generated nodes, so the fold, the table, and the
// virtualization all do their real work — while a rAF counter
// measures sustained frames during continuous scroll.
import { spawn } from "node:child_process";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import type { Route } from "playwright";
import { chromium } from "playwright";

import { BUDGETS } from "./budgets.ts";

const DEV_ENTRY = path.resolve(import.meta.dirname, "../server/src/dev.ts");
const WEB_DIST = path.resolve(import.meta.dirname, "../web/dist");

const nodeOf = (index: number) => ({
  apiVersion: "v1",
  kind: "Node",
  metadata: {
    creationTimestamp: "2026-11-01T09:00:00Z",
    labels: { "kubernetes.io/arch": "amd64" },
    name: `agent-${index}`,
  },
  spec: {},
  status: {
    addresses: [
      { address: `10.0.0.${(index % 254) + 1}`, type: "InternalIP" },
      { address: `agent-${index}`, type: "Hostname" },
    ],
    capacity: { cpu: "8", memory: "33554432Ki", pods: "110" },
    conditions: [
      { status: "True", type: "Ready" },
      { status: "False", type: "MemoryPressure" },
    ],
    nodeInfo: {
      architecture: "amd64",
      kernelVersion: "6.1.0-18-amd64",
      kubeletVersion: "v1.31.4",
      osImage: "Debian GNU/Linux 12 (bookworm)",
    },
  },
});

interface ChildWithStdout {
  readonly stdout: {
    readonly on: (event: string, listener: (chunk: Buffer) => void) => void;
  };
}

const listenPort = (child: ChildWithStdout): Promise<number> =>
  new Promise((resolve, reject) => {
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk.toString("utf-8");
      const match = /istening on http:\/\/\[::\]:(?<port>\d+)/u.exec(output)
        ?.groups?.port;
      if (match !== undefined) {
        resolve(Number(match));
      }
    });
    // A plain watchdog over the callback-shaped spawn boundary.
    // slop: the spawn boundary is callback-shaped by design
    setTimeout(
      () => reject(new Error(`server never listened: ${output}`)),
      15_000
    );
  });

const run = async (): Promise<void> => {
  const child = spawn(
    process.execPath,
    ["--experimental-strip-types", DEV_ENTRY],
    {
      env: {
        // The child's own env is the spawn boundary's contract;
        // this harness is an entry point, not a Config consumer.
        // slop: the spawn env is this entry point's own wiring
        ...process.env,
        CONSOLE_PORT: "0",
        CONSOLE_WEB_DIST: WEB_DIST,
      },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  const port = await listenPort(child);
  const browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { height: 800, width: 1920 },
  });
  const page = await context.newPage();
  // Ten thousand nodes through the real list wire format: the page's
  // own fold and table do the work; the route only feeds the data.
  const nodesAnswer: Route = (intercepted) =>
    intercepted.fulfill({
      body: JSON.stringify({
        apiVersion: "v1",
        items: Array.from({ length: BUDGETS.tableRows }, (_, index) =>
          nodeOf(index)
        ),
        kind: "List",
        metadata: { resourceVersion: "1" },
      }),
      contentType: "application/json",
    });
  await context.route(`**/api/v1/nodes**`, nodesAnswer);
  await page.goto(`http://127.0.0.1:${port}/machines`);
  await page.locator("table").first().waitFor({
    state: "attached",
    timeout: 20_000,
  });
  await sleep(500);
  const fps = await page.evaluate(async () => {
    const started = performance.now();
    let frames = 0;
    const scroller =
      document.querySelector<HTMLElement>(
        ".data-table-wrap"
      )?.firstElementChild;
    const tick = (): void => {
      frames += 1;
      if (scroller !== null) {
        scroller.scrollTop = (scroller.scrollTop + 600) % 60_000;
      }
      if (performance.now() - started < 2000) {
        requestAnimationFrame(tick);
      }
    };
    requestAnimationFrame(tick);
    // This waits inside the driven browser page, where Effect does
    // not exist; a plain timer is the page's own primitive.
    await new Promise((resolve) => {
      // slop: in-page timing, measured by the page not the harness
      setTimeout(resolve, 2200);
    });
    return frames / 2;
  });
  process.stdout.write(
    `fps: ${fps.toFixed(1)} over ${BUDGETS.tableRows} rows (floor ${BUDGETS.tableFpsFloor})\n`
  );
  await browser.close();
  child.kill("SIGTERM");
  if (fps < BUDGETS.tableFpsFloor) {
    process.stderr.write(`fps under floor: ${fps.toFixed(1)}\n`);
    process.exit(1);
  }
};

await run();
