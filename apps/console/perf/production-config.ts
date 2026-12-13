// Required production configuration fails before a listener is opened;
// an absent optional user allowlist keeps static access and denies RPC.
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { request } from "node:http";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";

const ENTRY = path.resolve(import.meta.dirname, "../server/dist/main.mjs");
const WEB = path.resolve(import.meta.dirname, "../web/dist");

const unusedPort = async () => {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    // slop: test harness must report a broken local port allocator
    throw new Error("no TCP port allocated");
  }
  const { port } = address;
  await new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
  });
  return port;
};

const launch = (env: NodeJS.ProcessEnv) => {
  const child = spawn(process.execPath, [ENTRY], {
    env: {
      CONSOLE_WEB_DIST: WEB,
      HOME: os.tmpdir(),
      NODE_ENV: "production",
      // slop: child receives only PATH from the inherited environment
      PATH: process.env.PATH ?? "/usr/bin:/bin",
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
  }>((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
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
  port: number
) => {
  const run = launch(env);
  let deadline: NodeJS.Timeout | undefined;
  const timedOut = new Promise<null>((resolve) => {
    // slop: bound a stuck child-process assertion
    deadline = setTimeout(() => resolve(null), 5000);
  });
  const outcome = await Promise.race([run.exit, timedOut]);
  if (deadline !== undefined) {
    clearTimeout(deadline);
  }
  if (outcome === null) {
    run.child.kill("SIGKILL");
    await run.exit;
    // slop: report a child that ignored the test deadline
    throw new Error(`${name}: production process did not exit`);
  }
  if (outcome.code === 0 || outcome.signal !== null) {
    // slop: assert the expected production failure outcome
    throw new Error(
      `${name}: expected stable nonzero exit, got ${JSON.stringify(outcome)}; ${run.output}`
    );
  }
  if (/istening on http/u.test(run.output)) {
    // slop: detect an unexpected production listener
    throw new Error(
      `${name}: emitted a listener announcement before failure; ${run.output}`
    );
  }
  const socket = createServer();
  const accepted = await new Promise<boolean>((resolve) => {
    socket.once("error", () => resolve(false));
    socket.listen(port, "127.0.0.1", () => {
      resolve(true);
    });
  });
  if (accepted) {
    await new Promise<void>((resolve) => {
      socket.close(() => {
        resolve();
      });
    });
  }
  if (!accepted) {
    // slop: detect the leaked socket under test
    throw new Error(`${name}: a socket remains bound on 127.0.0.1:${port}`);
  }
  process.stdout.write(
    `${name}: exit=${outcome.code}, no listener or bound socket\n`
  );
};

export const verifyConfiguration = async () => {
  const authDir = await mkdtemp(path.join(os.tmpdir(), "console-config-auth-"));
  // slop: this try/finally owns temporary process credentials
  try {
    const missingEndpointPort = await unusedPort();
    await expectEarlyFailure(
      "missing required Kubernetes endpoint",
      {
        CONSOLE_AUTH_DIR: authDir,
        CONSOLE_PORT: String(missingEndpointPort),
      },
      missingEndpointPort
    );

    const malformedPort = await unusedPort();
    await expectEarlyFailure(
      "malformed required listener port",
      {
        CONSOLE_AUTH_DIR: authDir,
        CONSOLE_PORT: "not-a-port",
      },
      malformedPort
    );

    // Empty/missing allowlist must leave the UI available while blocking RPC.
    const { boot } = await import("./production-lifecycle.ts");
    const instance = await boot({ allowlist: false });
    // slop: this try/finally owns a production child and its cleanup
    try {
      // slop: direct loopback request proves optional static access remains available
      const page = await fetch(`http://127.0.0.1:${instance.port}/machines`);
      const rpcStatus = await new Promise<number>((resolve, reject) => {
        const handshake = request(
          {
            headers: {
              connection: "Upgrade",
              origin: `http://127.0.0.1:${instance.port}`,
              "sec-fetch-site": "same-origin",
              "sec-websocket-key": Buffer.from(
                "synthetic console key"
              ).toString("base64"),
              "sec-websocket-version": "13",
              "tailscale-user-login": "not-allowlisted@local",
              upgrade: "websocket",
            },
            host: "127.0.0.1",
            method: "GET",
            path: "/rpc",
            port: instance.port,
          },
          (response) => {
            resolve(response.statusCode ?? 0);
            response.resume();
          }
        );
        handshake.once("upgrade", (response, socket) => {
          socket.destroy();
          reject(
            new Error(
              `missing user allowlist unexpectedly upgraded RPC (${response.statusCode})`
            )
          );
        });
        handshake.once("error", reject);
        handshake.end();
      });
      if (page.status !== 200 || rpcStatus !== 403) {
        // slop: pin fail-closed allowlist semantics
        throw new Error(
          `missing allowlist semantics changed: page=${page.status}, RPC=${rpcStatus}`
        );
      }
      process.stdout.write(
        "missing user allowlist: static page=200, WebSocket RPC=403\n"
      );
    } finally {
      await instance.close();
    }
  } finally {
    await rm(authDir, { force: true, recursive: true });
  }
};
