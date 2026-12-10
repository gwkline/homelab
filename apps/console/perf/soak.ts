// The server memory soak (SP-24): the assembled console server with
// the fixture boundaries, hammered with real requests, then its
// resident set read from /proc — the kernel's own number, not a
// self-report. The soak is long enough to shake out per-request
// retention, short enough for CI.
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";

import { BUDGETS } from "./budgets.ts";

const DEV_ENTRY = path.resolve(import.meta.dirname, "../server/src/dev.ts");
const WEB_DIST = path.resolve(import.meta.dirname, "../web/dist");
const REQUESTS = 2000;

interface ChildWithStdout {
  readonly pid?: number;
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

const rssMiB = async (pid: number): Promise<number> => {
  const status = await readFile(`/proc/${pid}/status`, "utf-8");
  const match = /^VmRSS:\s+(?<kib>\d+) kB$/mu.exec(status)?.groups?.kib;
  // /proc's VmRSS line is Linux's own accounting; a kernel that does
  // not write it cannot be soaked this way.
  return match === undefined ? undefined : Number(match) / 1024;
};

const run = async (): Promise<void> => {
  const child = spawn(
    process.execPath,
    ["--experimental-strip-types", DEV_ENTRY],
    {
      env: {
        // The child's own env is the spawn boundary's contract;
        // this soak is an entry point, not a Config consumer.
        // slop: the spawn env is this entry point's own wiring
        ...process.env,
        CONSOLE_PORT: "0",
        CONSOLE_WEB_DIST: WEB_DIST,
      },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  const port = await listenPort(child);
  for (let index = 0; index < REQUESTS; index += 1) {
    // The soak drives a spawned server from an entry point; there is
    // no Effect context here to hold an HttpClient service.
    // slop: entry-point load generation, not app boundary traffic
    const response = await fetch(`http://127.0.0.1:${port}/readyz`);
    if (response.status !== 200 && response.status !== 503) {
      child.kill("SIGTERM");
      process.stderr.write(`soak request answered ${response.status}\n`);
      process.exit(1);
    }
  }
  const used = await rssMiB(child.pid ?? -1);
  if (used === undefined) {
    child.kill("SIGTERM");
    process.stderr.write("soak: no VmRSS for the server process\n");
    process.exit(1);
  }
  process.stdout.write(
    `soak: ${REQUESTS} requests, resident ${used.toFixed(1)} MiB (budget ${BUDGETS.serverRssMiB})\n`
  );
  child.kill("SIGTERM");
  if (used > BUDGETS.serverRssMiB) {
    process.stderr.write(`soak over budget: ${used.toFixed(1)} MiB resident\n`);
    process.exit(1);
  }
};

await run();
