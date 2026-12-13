// Required production configuration fails before a listener is opened;
// an absent optional user allowlist keeps static access and denies RPC.
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import WebSocket from "ws";

const ENTRY = path.resolve(import.meta.dirname, "../server/dist/main.mjs");
const WEB = path.resolve(import.meta.dirname, "../web/dist");

const unusedPort = async () => {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("no TCP port allocated");
  const { port } = address;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
};

const launch = (env: NodeJS.ProcessEnv) => {
  const child = spawn(process.execPath, [ENTRY], {
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: os.tmpdir(),
      NODE_ENV: "production",
      CONSOLE_WEB_DIST: WEB,
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
  const exit = new Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
  }>((resolve) =>
    child.once("exit", (code, signal) => resolve({ code, signal })),
  );
  return {
    child,
    exit,
    get output() {
      return output;
    },
  };
};

const expectEarlyFailure = async (
  name: string,
  env: NodeJS.ProcessEnv,
  port: number,
) => {
  const run = launch(env);
  const outcome = await Promise.race([
    run.exit,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 5_000)),
  ]);
  if (outcome === null) {
    run.child.kill("SIGKILL");
    await run.exit;
    throw new Error(`${name}: production process did not exit`);
  }
  if (outcome.code === 0 || outcome.signal !== null) {
    throw new Error(
      `${name}: expected stable nonzero exit, got ${JSON.stringify(outcome)}; ${run.output}`,
    );
  }
  if (/istening on http/u.test(run.output)) {
    throw new Error(
      `${name}: emitted a listener announcement before failure; ${run.output}`,
    );
  }
  const socket = createServer();
  const accepted = await new Promise<boolean>((resolve) => {
    socket.once("error", () => resolve(false));
    socket.listen(port, "127.0.0.1", () => resolve(true));
  });
  if (accepted)
    await new Promise<void>((resolve) => socket.close(() => resolve()));
  if (!accepted)
    throw new Error(`${name}: a socket remains bound on 127.0.0.1:${port}`);
  process.stdout.write(
    `${name}: exit=${outcome.code}, no listener or bound socket\n`,
  );
};

export const verifyConfiguration = async () => {
  const authDir = await mkdtemp(path.join(os.tmpdir(), "console-config-auth-"));
  try {
    const missingEndpointPort = await unusedPort();
    await expectEarlyFailure(
      "missing required Kubernetes endpoint",
      {
        CONSOLE_AUTH_DIR: authDir,
        CONSOLE_PORT: String(missingEndpointPort),
      },
      missingEndpointPort,
    );

    const malformedPort = await unusedPort();
    await expectEarlyFailure(
      "malformed required listener port",
      {
        CONSOLE_AUTH_DIR: authDir,
        CONSOLE_PORT: "not-a-port",
      },
      malformedPort,
    );

    // Empty/missing allowlist must leave the UI available while blocking RPC.
    const { boot } = await import("./production-lifecycle.ts");
    const instance = await boot({ allowlist: false });
    try {
      const page = await fetch(`http://127.0.0.1:${instance.port}/machines`);
      const rpcStatus = await new Promise<number>((resolve, reject) => {
        const socket = new WebSocket(`ws://127.0.0.1:${instance.port}/rpc`, {
          headers: {
            origin: `http://127.0.0.1:${instance.port}`,
            "sec-fetch-site": "same-origin",
            "tailscale-user-login": "not-allowlisted@local",
          },
        });
        socket.once("unexpected-response", (_request, response) => {
          resolve(response.statusCode ?? 0);
          response.resume();
        });
        socket.once("open", () =>
          reject(new Error("missing user allowlist unexpectedly opened RPC")),
        );
        socket.once("error", reject);
      });
      if (page.status !== 200 || rpcStatus !== 403) {
        throw new Error(
          `missing allowlist semantics changed: page=${page.status}, RPC=${rpcStatus}`,
        );
      }
      process.stdout.write(
        "missing user allowlist: static page=200, WebSocket RPC=403\n",
      );
    } finally {
      await instance.close();
    }
  } finally {
    await rm(authDir, { recursive: true, force: true });
  }
};
