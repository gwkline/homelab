// Linux resident-memory soak against an isolated instance of the real server
// assembly. Every request body is consumed; RSS and peak RSS come from /proc.
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { NodeRuntime } from "@effect/platform-node";
import { Config, Effect } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { chromium } from "playwright";

import { BUDGETS } from "./budgets.ts";
import { listenPort, stopChild } from "./child-process.ts";
import type { FixtureChild } from "./child-process.ts";
import { failPerf, tryPerfPromise } from "./errors.ts";
import type { PerfError } from "./errors.ts";

const FIXTURE_ENTRY = path.resolve(import.meta.dirname, "fixture-server.ts");
const WEB_DIST = path.resolve(import.meta.dirname, "../web/dist");
const REQUESTS = 2000;
const WARMUP_ROWS = 1;
const RPC_WINDOW_MS = 5000;
// The first isolated run measured a 15.8 ms maximum; 1 s gives over 60x
// headroom while still failing a sustained transport regression.
const RPC_LATENCY_LIMIT_MS = 1000;
// The first run measured 95.7 MiB heap peak; 256 MiB allows ~2.7x growth
// while the existing stricter resident-memory ceiling remains in force.
const RPC_HEAP_LIMIT_MIB = 256;

const promise = tryPerfPromise;
const fail = failPerf;

const memoryMiB = (
  pid: number
): Effect.Effect<
  { readonly final: number; readonly peak: number },
  PerfError
> =>
  promise(() => readFile(`/proc/${pid}/status`, "utf-8")).pipe(
    Effect.flatMap((status) => {
      const value = (key: "VmRSS" | "VmHWM"): number | undefined => {
        const kib = new RegExp(`^${key}:\\s+(?<kib>\\d+) kB$`, "mu").exec(
          status
        )?.groups?.kib;
        return kib === undefined ? undefined : Number(kib) / 1024;
      };
      const final = value("VmRSS");
      const peak = value("VmHWM");
      if (final === undefined || peak === undefined) {
        return fail("/proc did not provide VmRSS and VmHWM for server process");
      }
      return Effect.succeed({ final, peak });
    })
  );

const getReady = (url: string) =>
  Effect.flatMap(HttpClient.get(url), (response) =>
    Effect.map(response.text, (body) => ({ body, status: response.status }))
  );

const runReadinessSoak = (url: string): Effect.Effect<void, PerfError> =>
  Effect.gen(function* () {
    let initialReady = false;
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const response = yield* getReady(url);
      if (response.status === 200 && response.body.startsWith("ok machines=")) {
        initialReady = true;
        break;
      }
      yield* Effect.sleep("100 millis");
    }
    if (!initialReady) {
      return yield* fail("server never reached ready state");
    }
    for (let index = 0; index < REQUESTS; index += 1) {
      const response = yield* getReady(url);
      if (
        response.status !== 200 ||
        !response.body.startsWith("ok machines=1")
      ) {
        return yield* fail(
          `soak request ${index + 1} failed: ${response.status} ${response.body}`
        );
      }
    }
  });

const percentile = (values: readonly number[], fraction: number): number => {
  const index = Math.min(
    values.length - 1,
    Math.ceil(values.length * fraction) - 1
  );
  return values[index] ?? 0;
};

// slop: the local browser harness owns one bounded fixed-window WebSocket sample and reports each failure mode
const sampleRpcWindow = async (
  browser: Awaited<ReturnType<typeof chromium.launch>>,
  url: string
) => {
  const rpcLatencies: number[] = [];
  const rpcOpenedAt = new Map<string, number>();
  let handshakeWaiter: ((latency: number) => void) | undefined;
  const nextHandshake = () =>
    new Promise<number>((resolve) => {
      handshakeWaiter = resolve;
    });
  const page = await (async () => {
    const context = await browser.newContext({
      extraHTTPHeaders: { "tailscale-user-login": "perf@local" },
    });
    const nextPage = await context.newPage();
    const cdp = await context.newCDPSession(nextPage);
    await cdp.send("Network.enable");
    cdp.on("Network.webSocketCreated", ({ requestId, url: socketUrl }) => {
      if (socketUrl.endsWith("/rpc")) {
        rpcOpenedAt.set(requestId, performance.now());
      }
    });
    cdp.on("Network.webSocketHandshakeResponseReceived", (event) => {
      const started = rpcOpenedAt.get(event.requestId);
      rpcOpenedAt.delete(event.requestId);
      if (started === undefined || !event.response.status) {
        return;
      }
      const latency = performance.now() - started;
      if (event.response.status === 101) {
        rpcLatencies.push(latency);
        handshakeWaiter?.(latency);
        handshakeWaiter = undefined;
      }
    });
    return nextPage;
  })();
  const startedAt = performance.now();
  const deadline = startedAt + RPC_WINDOW_MS;
  // slop: close the local browser on success, timeout, navigation failure, or assertion failure
  try {
    while (performance.now() < deadline) {
      const handshake = nextHandshake();
      // slop: timer delay needs a positive bound after the capture window ends
      const remaining = Math.max(1, deadline - performance.now());
      await page.goto(`${url.replace(/\/readyz$/u, "")}/machines`);
      await page.locator(".machines-summary").waitFor({ state: "visible" });
      const responseMs = await Promise.race([
        handshake,
        new Promise<never>((_resolve, reject) => {
          // slop: bound a local authenticated WebSocket handshake independently of the fixed capture window
          const timer = setTimeout(
            () =>
              reject(
                new Error("authenticated RPC handshake missed its bounded wait")
              ),
            Math.min(RPC_LATENCY_LIMIT_MS, remaining)
          );
          handshake.finally(() => clearTimeout(timer));
        }),
      ]);
      if (responseMs > RPC_LATENCY_LIMIT_MS) {
        // slop: fail the perf step when a measured RPC handshake breaks its threshold
        throw new Error(
          `RPC handshake latency ${responseMs.toFixed(1)} ms exceeded ${RPC_LATENCY_LIMIT_MS} ms`
        );
      }
    }
  } finally {
    await browser.close();
  }
  const elapsedMs = performance.now() - startedAt;
  if (rpcLatencies.length < 5) {
    // slop: fail when the bounded scenario cannot produce a useful latency distribution
    throw new Error(
      `RPC fixed window produced only ${rpcLatencies.length} authenticated samples`
    );
  }
  const sorted = [...rpcLatencies].toSorted((a, b) => a - b);
  const p50 = percentile(sorted, 0.5);
  const p95 = percentile(sorted, 0.95);
  const max = sorted.at(-1) ?? 0;
  if (p95 > RPC_LATENCY_LIMIT_MS) {
    // slop: enforce the reported regression threshold
    throw new Error(
      `RPC p95 latency ${p95.toFixed(1)} ms exceeded ${RPC_LATENCY_LIMIT_MS} ms`
    );
  }
  return { count: rpcLatencies.length, elapsedMs, max, p50, p95 };
};

const run = Effect.gen(function* () {
  const authDir = yield* promise(() =>
    mkdtemp(path.join(os.tmpdir(), "console-soak-auth-"))
  );
  const heapReport = path.join(authDir, "server-heap-peak");
  yield* promise(() =>
    writeFile(path.join(authDir, "users"), "perf=perf@local\n")
  );
  let child: FixtureChild | undefined;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  const work = Effect.gen(function* () {
    const webDist = yield* Config.String("CONSOLE_WEB_DIST").pipe(
      Config.withDefault(WEB_DIST)
    );
    child = spawn(
      process.execPath,
      ["--experimental-strip-types", FIXTURE_ENTRY],
      {
        env: {
          CONSOLE_AUTH_DIR: authDir,
          CONSOLE_HEAP_REPORT: heapReport,
          CONSOLE_PERF_ROWS: String(WARMUP_ROWS),
          CONSOLE_PORT: "0",
          CONSOLE_TRUST_TAILNET_LOGIN: "true",
          CONSOLE_WEB_DIST: webDist,
        },
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
    const port = yield* listenPort(child);
    const url = `http://127.0.0.1:${port}/readyz`;
    yield* runReadinessSoak(url);

    // A real browser exercises the authenticated production WebSocket RPC
    // transport. Each page reload opens a fresh watch subscription against
    // the same fixture-backed shared feed.
    browser = yield* promise(() => chromium.launch());
    const sampled = yield* promise(() => sampleRpcWindow(browser, url));
    browser = undefined;
    const { elapsedMs: rpcElapsedMs, count, max, p50, p95 } = sampled;

    if (child.pid === undefined) {
      return yield* fail("server process has no pid");
    }
    const { final, peak } = yield* memoryMiB(child.pid);
    process.stdout.write(
      `soak: ${REQUESTS} consumed readyz requests; peak ${peak.toFixed(1)} MiB; final ${final.toFixed(1)} MiB; budget ${BUDGETS.serverRssMiB} MiB\n`
    );
    if (peak > BUDGETS.serverRssMiB || final > BUDGETS.serverRssMiB) {
      return yield* fail(
        `server RSS over budget: peak ${peak.toFixed(1)} MiB, final ${final.toFixed(1)} MiB`
      );
    }
    yield* stopChild(child);
    const heapBytes = Number(
      yield* promise(() => readFile(heapReport, "utf-8"))
    );
    if (!Number.isFinite(heapBytes) || heapBytes <= 0) {
      return yield* fail("fixture did not report sampled server heap usage");
    }
    const heapPeakMiB = heapBytes / (1024 * 1024);
    const heapResult = heapPeakMiB <= RPC_HEAP_LIMIT_MIB ? "PASS" : "FAIL";
    const summary = `### Console API soak\n\n- Window: ${rpcElapsedMs.toFixed(0)} ms (target ${RPC_WINDOW_MS} ms)\n- Authenticated RPC handshakes: ${count}\n- Latency: p50 ${p50.toFixed(1)} ms, p95 ${p95.toFixed(1)} ms, max ${max.toFixed(1)} ms\n- Latency threshold: ${RPC_LATENCY_LIMIT_MS} ms for every sample and p95; **PASS**\n- Measured server heap peak: ${heapPeakMiB.toFixed(1)} MiB; threshold ${RPC_HEAP_LIMIT_MIB} MiB; **${heapResult}**\n- Existing server RSS: peak ${peak.toFixed(1)} MiB, final ${final.toFixed(1)} MiB; threshold ${BUDGETS.serverRssMiB} MiB\n`;
    process.stdout.write(summary);
    if (heapPeakMiB > RPC_HEAP_LIMIT_MIB) {
      return yield* fail(
        `server heap peak ${heapPeakMiB.toFixed(1)} MiB exceeded ${RPC_HEAP_LIMIT_MIB} MiB`
      );
    }
    const summaryPath = yield* Config.String("GITHUB_STEP_SUMMARY").pipe(
      Config.withDefault("")
    );
    if (summaryPath !== "") {
      yield* promise(() =>
        import("node:fs/promises").then(({ appendFile }) =>
          appendFile(summaryPath, `${summary}\n`)
        )
      );
    }
  }).pipe(Effect.provide(FetchHttpClient.layer));
  const cleanup = Effect.suspend(() => {
    const removeAuth = promise(() =>
      rm(authDir, { force: true, recursive: true })
    );
    const closeBrowser =
      browser === undefined ? Effect.void : promise(() => browser.close());
    const stop = child === undefined ? Effect.void : stopChild(child);
    return closeBrowser.pipe(Effect.andThen(stop), Effect.ensuring(removeAuth));
  });
  yield* work.pipe(Effect.ensuring(cleanup));
});

NodeRuntime.runMain(run);
