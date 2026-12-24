import { connect } from "node:net";
import os from "node:os";
import path from "node:path";
// Process-level reliability checks against the bundled production entry.
import { inspect } from "node:util";

import { Config, Console, Effect, FileSystem } from "effect";
import { HttpClient } from "effect/http";

import { BUDGETS } from "./budgets.ts";
import { spawnServer } from "./child-process.ts";
import { failPerf } from "./errors.ts";
import type { PerfError } from "./errors.ts";
import { socketsClosed, upstream } from "./production-upstream.ts";
import { record } from "./report.ts";

export const ENTRY = path.resolve(
  import.meta.dirname,
  "../server/dist/main.mjs"
);
const WEB = path.resolve(import.meta.dirname, "../web/dist");
const LOGIN = "perf@local";
const samples = 5;

/** Only PATH is inherited from the harness. */
export const productionEnv = (env: Record<string, string>) =>
  Config.String("PATH").pipe(
    Config.withDefault("/usr/bin:/bin"),
    Config.map((inherited) => ({
      CONSOLE_WEB_DIST: WEB,
      HOME: os.tmpdir(),
      NODE_ENV: "production",
      PATH: inherited,
      ...env,
    }))
  );

export const readyz = (port: number) =>
  Effect.gen(function* readyzProgram() {
    const response = yield* HttpClient.get(`http://127.0.0.1:${port}/readyz`);
    const body = yield* response.text;
    return {
      body,
      ok: response.status === 200 && body.startsWith("ok machines="),
      status: response.status,
    };
  });

/** A ready production server with its synthetic upstream, owned by the scope. */
export const boot = Effect.fnUntraced(function* boot({
  allowlist = true,
}: { readonly allowlist?: boolean } = {}) {
  const fs = yield* FileSystem.FileSystem;
  const authDir = yield* fs.makeTempDirectoryScoped({
    prefix: "console-life-auth-",
  });
  const fake = yield* upstream;
  if (allowlist) {
    yield* fs.writeFileString(path.join(authDir, "users"), `perf=${LOGIN}\n`);
  }
  const env = yield* productionEnv({
    CONSOLE_AUTH_DIR: authDir,
    CONSOLE_K8S_BASE: `http://127.0.0.1:${fake.port}`,
    CONSOLE_PORT: "0",
    CONSOLE_TRUST_TAILNET_LOGIN: "true",
    VICTORIA_METRICS_BASE: `http://127.0.0.1:${fake.port}`,
  });
  const started = performance.now();
  const server = yield* spawnServer([ENTRY], env);
  const port = yield* Effect.gen(function* waitUntilReady() {
    const listening = yield* server.listening;
    // The listener can precede route readiness.
    while (
      !(yield* readyz(listening).pipe(
        Effect.map((response) => response.ok),
        Effect.orElseSucceed(() => false)
      ))
    ) {
      if (!(yield* server.isRunning)) {
        return yield* failPerf(
          `server exited before readiness: ${yield* server.output}`
        );
      }
      yield* Effect.sleep("20 millis");
    }
    return listening;
  }).pipe(
    Effect.timeoutOrElse({
      duration: "20 seconds",
      orElse: () =>
        Effect.flatMap(server.output, (output) =>
          failPerf(`server did not reach /readyz within 20s: ${output}`)
        ),
    })
  );
  const elapsedMs = performance.now() - started;
  const close = Effect.gen(function* closeProgram() {
    const status = yield* server.stop("5 seconds");
    yield* socketsClosed(fake.sockets);
    return {
      forced: status._tag === "Signaled" && status.signal === "SIGKILL",
      status,
      upstreamConnections: fake.sockets.size,
    };
  });
  return { close, elapsedMs, port, server };
});

export const coldBoots = Effect.gen(function* coldBootsProgram() {
  const values: number[] = [];
  for (let index = 0; index < samples; index += 1) {
    values.push(
      yield* Effect.scoped(
        Effect.gen(function* coldBoot() {
          const instance = yield* boot();
          yield* instance.close;
          return instance.elapsedMs;
        })
      )
    );
  }
  const max = Math.max(...values);
  yield* record(
    `### Console cold production readiness\n\nSamples: ${values.map((n) => `${n.toFixed(1)} ms`).join(", ")}\n\nMaximum: ${max.toFixed(1)} ms; latency bound: ${BUDGETS.productionReadyMs} ms; separate 20,000 ms harness liveness deadline.\n`
  );
  if (max > BUDGETS.productionReadyMs) {
    return yield* failPerf(
      `cold production readiness exceeded ${BUDGETS.productionReadyMs} ms: ${max.toFixed(1)} ms`
    );
  }
});

export const assertPortClosed = (port: number) =>
  Effect.callback<boolean, PerfError>((resume) => {
    const fail = (message: string) => {
      socket.destroy();
      resume(failPerf(message));
    };
    const socket = connect({ host: "127.0.0.1", port });
    socket.once("connect", () => fail(`listener remains on 127.0.0.1:${port}`));
    socket.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ECONNREFUSED") {
        resume(Effect.succeed(true));
      } else {
        fail(error.message);
      }
    });
    socket.setTimeout(1000, () =>
      fail(`port ${port} did not refuse a connection`)
    );
    return Effect.sync(() => socket.destroy());
  });

const lifecycle = Effect.fnUntraced(function* lifecycle(number: number) {
  const instance = yield* boot();
  const response = yield* readyz(instance.port);
  if (!response.ok) {
    return yield* failPerf(
      `lifecycle ${number}: readyz failed (${response.status} ${response.body})`
    );
  }
  const stopped = yield* instance.close;
  if (stopped.forced) {
    return yield* failPerf(`lifecycle ${number}: required SIGKILL fallback`);
  }
  if (stopped.upstreamConnections !== 0) {
    return yield* failPerf(
      `lifecycle ${number}: ${stopped.upstreamConnections} synthetic upstream connections remained open`
    );
  }
  if (stopped.status._tag !== "Exited" || stopped.status.code !== 130) {
    return yield* failPerf(
      `lifecycle ${number}: unexpected child termination ${inspect(stopped.status)}`
    );
  }
  yield* assertPortClosed(instance.port);
}, Effect.scoped);

export const repeatedLifecycles = Effect.fnUntraced(
  function* repeatedLifecycles(count = 8) {
    for (let index = 0; index < count; index += 1) {
      yield* lifecycle(index + 1);
    }
    yield* Console.log(
      `production lifecycle: ${count} boots, ready requests, graceful SIGTERM exits; ports refused and upstream sockets closed after every cycle`
    );
  }
);
