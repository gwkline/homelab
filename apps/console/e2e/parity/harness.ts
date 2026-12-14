import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { test as base } from "playwright/test";

// The fixture server boots the assembled console (the fixture
// boundaries, the static serving) on an ephemeral port, the same way the
// screenshot harness does, so two runs cannot collide and the test never
// needs a cluster.
const APP_ROOT = path.resolve(import.meta.dirname, "../..");
const DEV_ENTRY = path.join(APP_ROOT, "server/src/dev.ts");
const WEB_DIST = path.join(APP_ROOT, "web/dist");

export interface ConsoleServer {
  readonly close: () => Promise<void>;
  readonly url: string;
}

// The promise wrapper is the child-process boundary: node:child_process
// is callback-shaped, and the spawned server is closed by hand at the end
// of the worker.
export const startConsole = (
  podsDenied = false,
  storageState?: string,
  servicesDenied = false,
  namespacesDenied = false,
  eventsDenied = false,
  localDiskFixture = false,
  jobsDenied = false,
  cronJobsDenied = false,
  logsDenied = false,
  ingressesDenied = false,
  knowledgeState: "available" | "denied" | "unconfigured" = "available"
): Promise<ConsoleServer> =>
  // slop: node:child_process is callback-shaped; this promise is the spawn boundary
  // oxlint-disable-next-line promise/avoid-new
  new Promise((resolve, reject) => {
    const authDir = mkdtempSync(path.join(tmpdir(), "console-e2e-"));
    writeFileSync(
      path.join(authDir, "users"),
      "fixture=fixture@example.test\n"
    );
    const child = spawn(
      process.execPath,
      ["--experimental-strip-types", DEV_ENTRY],
      {
        env: {
          // slop: the spawn env is this entry point's own wiring
          ...process.env,
          CONSOLE_AUTH_DIR: authDir,
          CONSOLE_FIXTURE_CRONJOBS_DENIED: cronJobsDenied ? "true" : "false",
          CONSOLE_FIXTURE_EVENTS_DENIED: eventsDenied ? "true" : "false",
          CONSOLE_FIXTURE_INGRESSES_DENIED: ingressesDenied ? "true" : "false",
          CONSOLE_FIXTURE_JOBS_DENIED: jobsDenied ? "true" : "false",
          CONSOLE_FIXTURE_LOCAL_DISK: localDiskFixture ? "true" : "false",
          CONSOLE_FIXTURE_KNOWLEDGE_STATE: knowledgeState,
          CONSOLE_FIXTURE_LOGS_DENIED: logsDenied ? "true" : "false",
          CONSOLE_FIXTURE_NAMESPACES_DENIED: namespacesDenied
            ? "true"
            : "false",
          CONSOLE_FIXTURE_PODS_DENIED: podsDenied ? "true" : "false",
          CONSOLE_FIXTURE_SERVICES_DENIED: servicesDenied ? "true" : "false",
          CONSOLE_PORT: "0",
          CONSOLE_TRUST_TAILNET_LOGIN: "true",
          CONSOLE_WEB_DIST: WEB_DIST,
          ...(storageState === undefined
            ? {}
            : { CONSOLE_FIXTURE_STORAGE_STATE: storageState }),
        },
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
    let output = "";
    const started = (chunk: string) => {
      output += chunk;
      const port = /istening on http:\/\/\[::\]:(?<port>\d+)/u.exec(output)
        ?.groups?.port;
      if (port !== undefined) {
        child.stdout?.off("data", started);
        resolve({
          close: async () => {
            if (child.exitCode === null) {
              child.kill("SIGTERM");
              await once(child, "exit");
              rmSync(authDir, { force: true, recursive: true });
            }
          },
          url: `http://127.0.0.1:${port}`,
        });
      }
    };
    child.stdout?.on("data", started);
    child.once("error", (error) => {
      rmSync(authDir, { force: true, recursive: true });
      reject(error);
    });
    // slop: a plain watchdog over the callback-shaped spawn boundary
    setTimeout(
      () => reject(new Error(`console never listened: ${output}`)),
      15_000
    );
  });

interface WorkerFixtures {
  readonly console: ConsoleServer;
  readonly deniedConsole: ConsoleServer;
  readonly eventsDeniedConsole: ConsoleServer;
  readonly ingressesDeniedConsole: ConsoleServer;
  readonly logsDeniedConsole: ConsoleServer;
  readonly namespaceDeniedConsole: ConsoleServer;
  readonly servicesDeniedConsole: ConsoleServer;
  readonly jobsDeniedConsole: ConsoleServer;
  readonly cronJobsDeniedConsole: ConsoleServer;
  readonly knowledgeDeniedConsole: ConsoleServer;
  readonly knowledgeUnconfiguredConsole: ConsoleServer;
}

interface TestFixtures {
  readonly localDiskConsole: () => Promise<ConsoleServer>;
  readonly storageConsole: (
    state: "denied" | "empty" | "failed" | "partial" | "unavailable"
  ) => Promise<ConsoleServer>;
}

// One console per worker: every spec walks the same fixture world, as
// the smoke suite drives one Console fixture world for the whole run.
export const test = base.extend<TestFixtures, WorkerFixtures>({
  console: [
    async ({ browserName: _browserName }, use) => {
      const server = await startConsole();
      await use(server);
      await server.close();
    },
    { scope: "worker" },
  ],
  cronJobsDeniedConsole: [
    async ({ browserName: _browserName }, use) => {
      const server = await startConsole(
        false,
        undefined,
        false,
        false,
        false,
        false,
        false,
        true
      );
      await use(server);
      await server.close();
    },
    { scope: "worker" },
  ],
  deniedConsole: [
    async ({ browserName: _browserName }, use) => {
      const server = await startConsole(true);
      await use(server);
      await server.close();
    },
    { scope: "worker" },
  ],
  eventsDeniedConsole: [
    async ({ browserName: _browserName }, use) => {
      const server = await startConsole(false, undefined, false, false, true);
      await use(server);
      await server.close();
    },
    { scope: "worker" },
  ],
  ingressesDeniedConsole: [
    async ({ browserName: _browserName }, use) => {
      const server = await startConsole(
        false,
        undefined,
        false,
        false,
        false,
        false,
        false,
        false,
        false,
        true
      );
      await use(server);
      await server.close();
    },
    { scope: "worker" },
  ],
  jobsDeniedConsole: [
    async ({ browserName: _browserName }, use) => {
      const server = await startConsole(
        false,
        undefined,
        false,
        false,
        false,
        false,
        true
      );
      await use(server);
      await server.close();
    },
    { scope: "worker" },
  ],
  localDiskConsole: async ({ browserName: _browserName }, use) => {
    const servers: ConsoleServer[] = [];
    await use(async () => {
      const server = await startConsole(
        false,
        undefined,
        false,
        false,
        false,
        true
      );
      servers.push(server);
      return server;
    });
    await Promise.all(servers.map((server) => server.close()));
  },
  knowledgeDeniedConsole: [
    async ({ browserName: _browserName }, use) => {
      const server = await startConsole(
        false,
        undefined,
        false,
        false,
        false,
        false,
        false,
        false,
        false,
        false,
        "denied"
      );
      await use(server);
      await server.close();
    },
    { scope: "worker" },
  ],
  knowledgeUnconfiguredConsole: [
    async ({ browserName: _browserName }, use) => {
      const server = await startConsole(
        false,
        undefined,
        false,
        false,
        false,
        false,
        false,
        false,
        false,
        false,
        "unconfigured"
      );
      await use(server);
      await server.close();
    },
    { scope: "worker" },
  ],
  logsDeniedConsole: [
    async ({ browserName: _browserName }, use) => {
      const server = await startConsole(
        false,
        undefined,
        false,
        false,
        false,
        false,
        false,
        false,
        true
      );
      await use(server);
      await server.close();
    },
    { scope: "worker" },
  ],
  namespaceDeniedConsole: [
    async ({ browserName: _browserName }, use) => {
      const server = await startConsole(false, undefined, false, true);
      await use(server);
      await server.close();
    },
    { scope: "worker" },
  ],
  page: async ({ page }, use) => {
    await page.setExtraHTTPHeaders({
      "tailscale-user-login": "fixture@example.test",
    });
    await use(page);
  },
  servicesDeniedConsole: [
    async ({ browserName: _browserName }, use) => {
      const server = await startConsole(false, undefined, true);
      await use(server);
      await server.close();
    },
    { scope: "worker" },
  ],
  storageConsole: async ({ browserName: _browserName }, use) => {
    const servers: ConsoleServer[] = [];
    await use(async (state) => {
      const server = await startConsole(false, state);
      servers.push(server);
      return server;
    });
    await Promise.all(servers.map((server) => server.close()));
  },
});
