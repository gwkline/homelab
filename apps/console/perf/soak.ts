// Linux resident-memory soak against an isolated instance of the real server
// assembly. Every request body is consumed; RSS and peak RSS come from /proc.
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { NodeRuntime } from "@effect/platform-node";
import { Config, Effect } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";

import { BUDGETS } from "./budgets.ts";
import { listenPort, stopChild } from "./child-process.ts";
import type { FixtureChild } from "./child-process.ts";

const FIXTURE_ENTRY = path.resolve(import.meta.dirname, "fixture-server.ts");
const WEB_DIST = path.resolve(import.meta.dirname, "../web/dist");
const REQUESTS = 2000;
const WARMUP_ROWS = 1;

const promise = <A>(run: () => Promise<A>): Effect.Effect<A, Error> =>
  Effect.tryPromise({
    catch: (error) =>
      error instanceof Error ? error : new Error(String(error)),
    try: run,
  });

const fail = (message: string) => Effect.fail(new Error(message));

const memoryMiB = (
  pid: number
): Effect.Effect<{ readonly final: number; readonly peak: number }, Error> =>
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

const run = Effect.gen(function* () {
  const authDir = yield* promise(() =>
    mkdtemp(path.join(os.tmpdir(), "console-soak-auth-"))
  );
  let child: FixtureChild | undefined;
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
          CONSOLE_PERF_ROWS: String(WARMUP_ROWS),
          CONSOLE_PORT: "0",
          CONSOLE_WEB_DIST: webDist,
        },
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
    const port = yield* listenPort(child);
    const url = `http://127.0.0.1:${port}/readyz`;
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
  }).pipe(Effect.provide(FetchHttpClient.layer));
  const cleanup = Effect.suspend(() => {
    const removeAuth = promise(() =>
      rm(authDir, { force: true, recursive: true })
    );
    return child === undefined
      ? removeAuth
      : stopChild(child).pipe(Effect.ensuring(removeAuth));
  });
  yield* work.pipe(Effect.ensuring(cleanup));
});

NodeRuntime.runMain(run);
