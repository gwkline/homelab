import { realpathSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import {
  Config,
  ConfigProvider,
  Console,
  Effect,
  FileSystem,
  Layer,
} from "effect";
import { FetchHttpClient } from "effect/http";

import { runBrowserPasses } from "./browser.ts";
import { checkConsoleRbac } from "./can-i.ts";
import { consoleKubectl, Kubectl } from "./command.ts";
import {
  authSecret,
  buildAndLoad,
  createNamespaces,
  exportKubeconfig,
  image,
  login,
  pod,
  withDisposableContext,
} from "./kind.ts";
import { consolePod, namespace } from "./manifests.ts";
import { fail } from "./smoke-error.ts";

export const settings = Effect.runSync(
  Effect.gen(function* () {
    return {
      baseUrl: yield* Config.String("CONSOLE_E2E_URL").pipe(
        Config.withDefault("")
      ),
      fixtureImage: yield* Config.String("CONSOLE_E2E_FIXTURE_IMAGE").pipe(
        Config.withDefault("")
      ),
      login: yield* Config.String("CONSOLE_E2E_LOGIN").pipe(
        Config.withDefault("")
      ),
      nodeName: yield* Config.String("CONSOLE_E2E_WATCH_NODE_NAME").pipe(
        Config.withDefault("")
      ),
      postRestart:
        (yield* Config.String("CONSOLE_E2E_POST_RESTART").pipe(
          Config.withDefault("")
        )) === "1",
      readyFile: yield* Config.String("CONSOLE_E2E_WATCH_READY_FILE").pipe(
        Config.withDefault("")
      ),
    };
  }).pipe(
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromEnv()
    )
  )
);

const config = Config.all({
  disposable: Config.String("CONSOLE_E2E_DISPOSABLE").pipe(
    Config.withDefault("")
  ),
  kindOwnsCleanup: Config.String("CONSOLE_E2E_KIND_OWNS_CLEANUP").pipe(
    Config.withDefault("0")
  ),
  port: Config.String("CONSOLE_E2E_PORT").pipe(Config.withDefault("3934")),
});

export const runSmoke = Effect.gen(function* () {
  const { disposable, kindOwnsCleanup, port } = yield* config;
  if (disposable !== "1") {
    return yield* fail(
      "set CONSOLE_E2E_DISPOSABLE=1 only for a disposable Kind cluster"
    );
  }
  const fs = yield* FileSystem.FileSystem;
  const work = yield* fs.makeTempDirectoryScoped({ prefix: "console-e2e." });
  const kubeconfig = path.join(work, "config");
  const env = { KUBECONFIG: kubeconfig };
  yield* exportKubeconfig(kubeconfig);

  const kubectl = consoleKubectl(env);
  yield* withDisposableContext(
    env,
    Effect.gen(function* () {
      yield* buildAndLoad;
      yield* Console.log("==> create isolated namespace and Console RBAC");
      yield* createNamespaces(kubectl, kindOwnsCleanup === "1");
      yield* kubectl(["apply", "-f", "deploy/console/base/rbac.yaml"]);
      yield* kubectl([
        "create",
        "secret",
        "generic",
        authSecret,
        "-n",
        namespace,
        `--from-literal=users=trial=${login}`,
      ]);
      const writePod = Effect.gen(function* () {
        yield* kubectl(["apply", "-f", "-"], {
          stdin: consolePod({ authSecret, image, pod }),
        });
        yield* kubectl(
          [
            "wait",
            "--for=condition=ready",
            `pod/${pod}`,
            "-n",
            namespace,
            "--timeout=300s",
          ],
          { timeoutMs: 315_000 }
        ).pipe(Effect.mapError(() => fail("Console did not become Ready")));
      });
      yield* writePod;
      yield* checkConsoleRbac(env);
      yield* runBrowserPasses(
        env,
        port || "3934",
        path.join(work, "watch-ready"),
        writePod
      );
    })
  );
}).pipe(Effect.scoped);

const [, entry] = process.argv;
if (
  entry !== undefined &&
  pathToFileURL(realpathSync(entry)).href === import.meta.url
) {
  NodeRuntime.runMain(
    runSmoke.pipe(
      Effect.tapErrorTag("ConsoleRuntimeSmokeError", (error) =>
        Console.error(error.message)
      ),
      Effect.provide(
        Layer.merge(
          Layer.provideMerge(Kubectl.layer, NodeServices.layer),
          FetchHttpClient.layer
        )
      ),
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromEnv()
      )
    )
  );
}
