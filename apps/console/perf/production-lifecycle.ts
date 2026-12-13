// Process-level reliability checks against the bundled production entry.
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import type { Socket } from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { BUDGETS } from "./budgets.ts";
import { listen, makeUpstream } from "./production-upstream.ts";

const ENTRY = path.resolve(import.meta.dirname, "../server/dist/main.mjs");
const WEB = path.resolve(import.meta.dirname, "../web/dist");
const LOGIN = "perf@local";
const samples = 5;

// slop: one helper owns production process startup and isolated local fixtures
const boot = async ({ allowlist = true }: { allowlist?: boolean } = {}) => {
  const authDir = await mkdtemp(path.join(os.tmpdir(), "console-life-auth-"));
  const upstream = makeUpstream();
  const upstreamSockets = new Set<Socket>();
  upstream.on("connection", (socket: Socket) => {
    upstreamSockets.add(socket);
    socket.once("close", () => upstreamSockets.delete(socket));
  });
  const upstreamPort = await listen(upstream);
  if (upstreamPort === null) {
    // slop: fail when the local fixture cannot bind
    throw new Error("fixture upstream failed to listen");
  }
  if (allowlist) {
    await writeFile(path.join(authDir, "users"), `perf=${LOGIN}\n`);
  }
  const child = spawn(process.execPath, [ENTRY], {
    env: {
      CONSOLE_AUTH_DIR: authDir,
      CONSOLE_K8S_BASE: `http://127.0.0.1:${upstreamPort}`,
      CONSOLE_PORT: "0",
      CONSOLE_TRUST_TAILNET_LOGIN: "true",
      CONSOLE_WEB_DIST: WEB,
      HOME: os.tmpdir(),
      NODE_ENV: "production",
      // slop: child receives only PATH from the inherited environment
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      VICTORIA_METRICS_BASE: `http://127.0.0.1:${upstreamPort}`,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
  const exitPromise = new Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
  }>((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  const close = async () => {
    let forced = false;
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      await raceDeadline(exitPromise, 5000);
      if (child.exitCode === null && child.signalCode === null) {
        forced = true;
        child.kill("SIGKILL");
      }
      await exitPromise;
    }
    if (upstreamSockets.size > 0) {
      await new Promise<void>((resolve, reject) => {
        // slop: bound how long actual socket close events may take
        const timer = setTimeout(
          () =>
            reject(
              new Error(
                `${upstreamSockets.size} synthetic upstream sockets did not close within 5,000 ms`
              )
            ),
          5000
        );
        const check = () => {
          if (upstreamSockets.size === 0) {
            clearTimeout(timer);
            resolve();
          }
        };
        for (const socket of upstreamSockets) {
          socket.once("close", check);
        }
      });
    }
    const upstreamConnections = upstreamSockets.size;
    upstream.closeAllConnections();
    await new Promise<void>((resolve) => {
      upstream.close(() => {
        resolve();
      });
    });
    await rm(authDir, { force: true, recursive: true });
    return { forced, upstreamConnections };
  };
  // slop: release the child and local upstream when boot/readiness fails
  try {
    const started = performance.now();
    let port: number | undefined;
    while (performance.now() - started < 20_000) {
      const match = /istening on http:\/\/\[::\]:(?<port>\d+)/u.exec(output);
      if (match?.groups?.port) {
        port = Number(match.groups.port);
      }
      if (port !== undefined) {
        // slop: production startup probe is limited to this local fixture
        try {
          // slop: exercise actual bundled-server readiness over loopback
          const response = await fetch(`http://127.0.0.1:${port}/readyz`);
          const body = await response.text();
          if (response.status === 200 && body.startsWith("ok machines=")) {
            return {
              child,
              close,
              elapsedMs: performance.now() - started,
              output,
              port,
            };
          }
          // slop: listener startup may race the first loopback probe
        } catch {
          // The listener can precede route readiness; poll until ready or deadline.
        }
      }
      if (child.exitCode !== null || child.signalCode !== null) {
        // slop: report the captured child output when readiness fails
        throw new Error(`server exited before readiness: ${output}`);
      }
      await delay(20);
    }
    // slop: fail when actual readiness misses the liveness deadline
    throw new Error(`server did not reach /readyz within 20s: ${output}`);
    // slop: cleanup temporary credentials and upstream sockets on failure
  } catch (error) {
    await close();
    // slop: preserve the original failure after resource cleanup
    throw error;
  }
};

const record = async (markdown: string) => {
  process.stdout.write(`${markdown}\n`);
  // slop: Actions supplies this path for the test's CI summary artifact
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
    `### Console cold production readiness\n\nSamples: ${values.map((n) => `${n.toFixed(1)} ms`).join(", ")}\n\nMaximum: ${max.toFixed(1)} ms; latency bound: ${BUDGETS.productionReadyMs} ms; separate 20,000 ms harness liveness deadline.\n`
  );
  if (max > BUDGETS.productionReadyMs) {
    // slop: enforce the measured production startup regression bound
    throw new Error(
      `cold production readiness exceeded ${BUDGETS.productionReadyMs} ms: ${max.toFixed(1)} ms`
    );
  }
  return { max, samples: values };
};

export { boot, coldBoots };

export const assertPortClosed = (port: number) =>
  new Promise<void>((resolve, reject) => {
    const socket = connect({ host: "127.0.0.1", port });
    socket.once("connect", () => {
      socket.destroy();
      // slop: failure means the production port is still leaked
      reject(new Error(`listener remains on 127.0.0.1:${port}`));
    });
    socket.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ECONNREFUSED") {
        resolve();
      } else {
        reject(error);
      }
    });
    socket.setTimeout(1000, () => {
      socket.destroy();
      // slop: fail if a loopback port neither refuses nor completes
      reject(new Error(`port ${port} did not refuse a connection`));
    });
  });

export const raceDeadline = async <A>(
  task: Promise<A>,
  milliseconds: number
) => {
  const controller = new AbortController();
  // slop: always cancel the losing timer after the race completes
  try {
    return await Promise.race([
      task,
      delay(milliseconds, undefined, { signal: controller.signal }).then(
        () => null
      ),
    ]);
  } finally {
    controller.abort();
  }
};

export const repeatedLifecycles = async (count = 8) => {
  for (let index = 0; index < count; index += 1) {
    const instance = await boot();
    // slop: consume a real loopback request in every production lifecycle
    const response = await fetch(`http://127.0.0.1:${instance.port}/readyz`);
    const body = await response.text();
    if (response.status !== 200 || !body.startsWith("ok machines=")) {
      await instance.close();
      // slop: fail on any lifecycle request not consumed successfully
      throw new Error(
        `lifecycle ${index + 1}: readyz failed (${response.status} ${body})`
      );
    }
    const stopped = await instance.close();
    if (stopped.forced) {
      // slop: a forced kill is a lifecycle regression
      throw new Error(`lifecycle ${index + 1}: required SIGKILL fallback`);
    }
    if (stopped.upstreamConnections !== 0) {
      // slop: detect synthetic upstream connection leaks
      throw new Error(
        `lifecycle ${index + 1}: ${stopped.upstreamConnections} synthetic upstream connections remained open`
      );
    }
    if (instance.child.exitCode !== 130 || instance.child.signalCode !== null) {
      // slop: verify natural SIGTERM exit code and signal
      throw new Error(
        `lifecycle ${index + 1}: unexpected child termination (${instance.child.exitCode}, ${instance.child.signalCode})`
      );
    }
    await assertPortClosed(instance.port);
  }
  process.stdout.write(
    `production lifecycle: ${count} boots, ready requests, graceful SIGTERM exits; ports refused and upstream sockets closed after every cycle\n`
  );
};
