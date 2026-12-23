import { Console, Effect, Fiber, FileSystem, Schedule } from "effect";
import { HttpClient } from "effect/http";

import { consoleKubectl, external } from "./command.ts";
import { image, login, pod } from "./kind.ts";
import { namespace, watchPod } from "./manifests.ts";
import { fail } from "./smoke-error.ts";

const forward = (env: Record<string, string>, port: string) =>
  external(
    "kubectl",
    ["port-forward", `pod/${pod}`, `${port}:8788`, "-n", namespace],
    {
      env,
      extendEnv: true,
    }
  ).pipe(Effect.forkScoped);

const waitForReady = Effect.fnUntraced(function* (
  url: string,
  restarted: boolean
) {
  const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
  const unavailable = fail(
    restarted
      ? "restarted Console did not become Ready"
      : "Console health/readiness failed"
  );
  yield* Effect.gen(function* () {
    if (!restarted) {
      const health = yield* client.get(`${url}/healthz`);
      yield* health.text;
    }
    const ready = yield* client.get(`${url}/readyz`);
    const body = yield* ready.text;
    if (!body.startsWith("ok machines=")) {
      return yield* unavailable;
    }
  }).pipe(
    Effect.retry(Schedule.spaced("500 millis")),
    Effect.timeoutOrElse({ duration: "60 seconds", orElse: () => unavailable })
  );
});

const playwright = (env: Record<string, string>) =>
  external(
    process.execPath,
    [
      "../../node_modules/playwright/cli.js",
      "test",
      "--config",
      "e2e/runtime/playwright.config.ts",
    ],
    {
      cwd: "apps/console",
      env,
      extendEnv: true,
    }
  );

const waitForBrowserWatch = Effect.fnUntraced(function* (
  readyFile: string,
  browser: Fiber.Fiber<void, unknown>
) {
  const fs = yield* FileSystem.FileSystem;
  const missing = fail("browser did not establish the restarted pod watch");
  const check = fs.exists(readyFile).pipe(
    Effect.filterOrFail(
      (exists) => exists,
      () => missing
    )
  );
  yield* Effect.raceFirst(
    check.pipe(Effect.retry(Schedule.spaced("1 second"))),
    Fiber.await(browser).pipe(Effect.andThen(check))
  ).pipe(
    Effect.timeoutOrElse({ duration: "60 seconds", orElse: () => missing })
  );
});

export const runBrowserPasses = Effect.fnUntraced(function* <E, R>(
  env: Record<string, string>,
  port: string,
  readyFile: string,
  writePod: Effect.Effect<void, E, R>
) {
  const kubectl = consoleKubectl(env);
  const url = `http://127.0.0.1:${port}`;
  const browserEnv = {
    ...env,
    CONSOLE_E2E_FIXTURE_IMAGE: image,
    CONSOLE_E2E_LOGIN: login,
    CONSOLE_E2E_URL: url,
  };
  yield* Effect.scoped(
    Effect.gen(function* () {
      yield* forward(env, port);
      yield* waitForReady(url, false);
      yield* playwright({ ...browserEnv, CONSOLE_E2E_POST_RESTART: "0" }).pipe(
        Effect.mapError(() => fail("Console auth/browser smoke failed"))
      );
    })
  );

  yield* kubectl(["delete", "pod", pod, "-n", namespace, "--wait=true"], {
    timeoutMs: 315_000,
  });
  yield* writePod;
  yield* forward(env, port);
  yield* waitForReady(url, true);
  const nodeName = yield* kubectl([
    "get",
    "nodes",
    "-o",
    "jsonpath={.items[0].metadata.name}",
  ]);
  if (nodeName === "") {
    return yield* fail("Kind node name is missing");
  }
  const browser = yield* playwright({
    ...browserEnv,
    CONSOLE_E2E_POST_RESTART: "1",
    CONSOLE_E2E_WATCH_NODE_NAME: nodeName,
    CONSOLE_E2E_WATCH_READY_FILE: readyFile,
  }).pipe(Effect.forkScoped);
  yield* waitForBrowserWatch(readyFile, browser);
  yield* kubectl(["apply", "-f", "-"], { stdin: watchPod(image, nodeName) });
  yield* Fiber.join(browser).pipe(
    Effect.mapError(() => fail("Console live pod watch failed"))
  );
  yield* Console.log(
    "PASS: Console auth denials, read-only RBAC, health, live watch, restart and browser smoke"
  );
}, Effect.scoped);
