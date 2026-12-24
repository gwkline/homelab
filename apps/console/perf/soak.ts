// Linux resident-memory soak against an isolated instance of the real server
// assembly. Every request body is consumed; RSS and peak RSS come from /proc.
import path from "node:path";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Config, Console, Deferred, Effect, FileSystem, Layer } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";

import { browser } from "./browser.ts";
import { BUDGETS } from "./budgets.ts";
import { spawnServer } from "./child-process.ts";
import { failPerf, tryPerfPromise } from "./errors.ts";
import { record } from "./report.ts";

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

const memoryMiB = Effect.fnUntraced(function* memoryMiB(pid: number) {
  const fs = yield* FileSystem.FileSystem;
  const status = yield* fs.readFileString(`/proc/${pid}/status`);
  const value = (key: "VmRSS" | "VmHWM"): number | undefined => {
    const kib = new RegExp(`^${key}:\\s+(?<kib>\\d+) kB$`, "mu").exec(status)
      ?.groups?.kib;
    return kib === undefined ? undefined : Number(kib) / 1024;
  };
  const final = value("VmRSS");
  const peak = value("VmHWM");
  if (final === undefined || peak === undefined) {
    return yield* failPerf(
      "/proc did not provide VmRSS and VmHWM for server process"
    );
  }
  return { final, peak };
});

const getReady = (url: string) =>
  Effect.flatMap(HttpClient.get(url), (response) =>
    Effect.map(response.text, (body) => ({ body, status: response.status }))
  );

const runReadinessSoak = Effect.fnUntraced(function* runReadinessSoak(
  url: string
) {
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
    return yield* failPerf("server never reached ready state");
  }
  for (let index = 0; index < REQUESTS; index += 1) {
    const response = yield* getReady(url);
    if (response.status !== 200 || !response.body.startsWith("ok machines=1")) {
      return yield* failPerf(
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

// One bounded fixed-window sample of authenticated WebSocket handshakes. Each
// page reload opens a fresh watch subscription against the shared feed.
const sampleRpcWindow = Effect.fnUntraced(function* sampleRpcWindow(
  url: string
) {
  const chrome = yield* browser;
  const rpcLatencies: number[] = [];
  const rpcOpenedAt = new Map<string, number>();
  let handshake = yield* Deferred.make<number>();
  const context = yield* tryPerfPromise(() =>
    chrome.newContext({
      extraHTTPHeaders: { "tailscale-user-login": "perf@local" },
    })
  );
  const page = yield* tryPerfPromise(() => context.newPage());
  const cdp = yield* tryPerfPromise(() => context.newCDPSession(page));
  yield* tryPerfPromise(() => cdp.send("Network.enable"));
  cdp.on("Network.webSocketCreated", ({ requestId, url: socketUrl }) => {
    if (socketUrl.endsWith("/rpc")) {
      rpcOpenedAt.set(requestId, performance.now());
    }
  });
  cdp.on("Network.webSocketHandshakeResponseReceived", (event) => {
    const started = rpcOpenedAt.get(event.requestId);
    rpcOpenedAt.delete(event.requestId);
    if (started === undefined || event.response.status !== 101) {
      return;
    }
    const latency = performance.now() - started;
    rpcLatencies.push(latency);
    Deferred.doneUnsafe(handshake, Effect.succeed(latency));
  });
  const startedAt = performance.now();
  const deadline = startedAt + RPC_WINDOW_MS;
  while (performance.now() < deadline) {
    handshake = yield* Deferred.make<number>();
    // slop: timer delay needs a positive bound after the capture window ends
    const remaining = Math.max(1, deadline - performance.now());
    yield* tryPerfPromise(() =>
      page.goto(`${url.replace(/\/readyz$/u, "")}/machines`)
    );
    yield* tryPerfPromise(() =>
      page.locator(".machines-summary").waitFor({ state: "visible" })
    );
    const responseMs = yield* Deferred.await(handshake).pipe(
      Effect.timeoutOrElse({
        duration: Math.min(RPC_LATENCY_LIMIT_MS, remaining),
        orElse: () =>
          failPerf("authenticated RPC handshake missed its bounded wait"),
      })
    );
    if (responseMs > RPC_LATENCY_LIMIT_MS) {
      return yield* failPerf(
        `RPC handshake latency ${responseMs.toFixed(1)} ms exceeded ${RPC_LATENCY_LIMIT_MS} ms`
      );
    }
  }
  const elapsedMs = performance.now() - startedAt;
  if (rpcLatencies.length < 5) {
    return yield* failPerf(
      `RPC fixed window produced only ${rpcLatencies.length} authenticated samples`
    );
  }
  const sorted = [...rpcLatencies].toSorted((a, b) => a - b);
  const p50 = percentile(sorted, 0.5);
  const p95 = percentile(sorted, 0.95);
  const max = sorted.at(-1) ?? 0;
  if (p95 > RPC_LATENCY_LIMIT_MS) {
    return yield* failPerf(
      `RPC p95 latency ${p95.toFixed(1)} ms exceeded ${RPC_LATENCY_LIMIT_MS} ms`
    );
  }
  return { count: rpcLatencies.length, elapsedMs, max, p50, p95 };
}, Effect.scoped);

const run = Effect.gen(function* soak() {
  const fs = yield* FileSystem.FileSystem;
  const authDir = yield* fs.makeTempDirectoryScoped({
    prefix: "console-soak-auth-",
  });
  const heapReport = path.join(authDir, "server-heap-peak");
  yield* fs.writeFileString(path.join(authDir, "users"), "perf=perf@local\n");
  const webDist = yield* Config.String("CONSOLE_WEB_DIST").pipe(
    Config.withDefault(WEB_DIST)
  );
  const server = yield* spawnServer(
    ["--experimental-strip-types", FIXTURE_ENTRY],
    {
      CONSOLE_AUTH_DIR: authDir,
      CONSOLE_HEAP_REPORT: heapReport,
      CONSOLE_PERF_ROWS: String(WARMUP_ROWS),
      CONSOLE_PORT: "0",
      CONSOLE_TRUST_TAILNET_LOGIN: "true",
      CONSOLE_WEB_DIST: webDist,
    }
  );
  const url = `http://127.0.0.1:${yield* server.listening}/readyz`;
  yield* runReadinessSoak(url);

  const {
    elapsedMs: rpcElapsedMs,
    count,
    max,
    p50,
    p95,
  } = yield* sampleRpcWindow(url);

  const { final, peak } = yield* memoryMiB(server.pid);
  yield* Console.log(
    `soak: ${REQUESTS} consumed readyz requests; peak ${peak.toFixed(1)} MiB; final ${final.toFixed(1)} MiB; budget ${BUDGETS.serverRssMiB} MiB`
  );
  if (peak > BUDGETS.serverRssMiB || final > BUDGETS.serverRssMiB) {
    return yield* failPerf(
      `server RSS over budget: peak ${peak.toFixed(1)} MiB, final ${final.toFixed(1)} MiB`
    );
  }
  yield* server.stop();
  const heapBytes = Number(yield* fs.readFileString(heapReport));
  if (!Number.isFinite(heapBytes) || heapBytes <= 0) {
    return yield* failPerf("fixture did not report sampled server heap usage");
  }
  const heapPeakMiB = heapBytes / (1024 * 1024);
  const heapResult = heapPeakMiB <= RPC_HEAP_LIMIT_MIB ? "PASS" : "FAIL";
  const summary = `### Console API soak\n\n- Window: ${rpcElapsedMs.toFixed(0)} ms (target ${RPC_WINDOW_MS} ms)\n- Authenticated RPC handshakes: ${count}\n- Latency: p50 ${p50.toFixed(1)} ms, p95 ${p95.toFixed(1)} ms, max ${max.toFixed(1)} ms\n- Latency threshold: ${RPC_LATENCY_LIMIT_MS} ms for every sample and p95; **PASS**\n- Measured server heap peak: ${heapPeakMiB.toFixed(1)} MiB; threshold ${RPC_HEAP_LIMIT_MIB} MiB; **${heapResult}**\n- Existing server RSS: peak ${peak.toFixed(1)} MiB, final ${final.toFixed(1)} MiB; threshold ${BUDGETS.serverRssMiB} MiB\n`;
  yield* record(summary);
  if (heapPeakMiB > RPC_HEAP_LIMIT_MIB) {
    return yield* failPerf(
      `server heap peak ${heapPeakMiB.toFixed(1)} MiB exceeded ${RPC_HEAP_LIMIT_MIB} MiB`
    );
  }
});

run.pipe(
  Effect.scoped,
  Effect.provide(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer)),
  NodeRuntime.runMain
);
