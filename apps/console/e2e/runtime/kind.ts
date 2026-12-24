import { Console, Effect } from "effect";

import type { consoleKubectl } from "./command.ts";
import { captured, external, Kubectl } from "./command.ts";
import { namespace, watchFixture } from "./manifests.ts";
import { fail } from "./smoke-error.ts";

const cluster = "console-runtime-e2e";
const context = `kind-${cluster}`;
const loopback = /^https:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+$/u;
export const pod = "console-runtime-e2e";
export const authSecret = "console-runtime-e2e-auth";
export const image = "console-e2e:local";
export const login = "trial@example.invalid";

export const exportKubeconfig = Effect.fnUntraced(function* (
  kubeconfig: string
) {
  const env = { KUBECONFIG: kubeconfig };
  const clusters = yield* captured("kind", ["get", "clusters"], env).pipe(
    Effect.mapError(() => fail(`expected disposable Kind cluster ${cluster}`))
  );
  if (
    clusters.exitCode !== 0 ||
    !clusters.stdout.split("\n").includes(cluster)
  ) {
    return yield* fail(`expected disposable Kind cluster ${cluster}`);
  }
  yield* external(
    "kind",
    ["export", "kubeconfig", "--name", cluster, "--kubeconfig", kubeconfig],
    {
      env,
      extendEnv: true,
      stderr: "ignore",
      stdout: "ignore",
    }
  ).pipe(Effect.mapError(() => fail("cannot export Kind kubeconfig")));
});

const existingObjects = [
  ["namespace", namespace],
  ["namespace", "sandbox"],
  ["clusterrole/console-logs", "-n", namespace],
  ["serviceaccount/console", "-n", namespace],
  ["clusterrole/console-reader", "-n", namespace],
  ["clusterrolebinding/console-reader", "-n", namespace],
];

export const withDisposableContext = Effect.fnUntraced(function* <A, E, R>(
  env: Record<string, string>,
  use: Effect.Effect<A, E, R>
) {
  const kubectl = yield* Kubectl;
  const read = (args: readonly string[]) => kubectl.run(args, env);
  const active = yield* read(["config", "current-context"]);
  const currentContext = active.stdout.replace(/\n+$/u, "");
  if (active.exitCode !== 0 || currentContext !== context) {
    return yield* fail(`context is ${currentContext}, not ${context}`);
  }
  const api = yield* read([
    "config",
    "view",
    "--minify",
    "-o",
    "jsonpath={.clusters[0].cluster.server}",
  ]);
  const server = api.stdout.replace(/\n+$/u, "");
  if (api.exitCode !== 0 || !loopback.test(server)) {
    return yield* fail(`API server ${server} is not loopback`);
  }
  for (const args of existingObjects) {
    const result = yield* read([
      "get",
      ...args,
      "--ignore-not-found",
      "-o",
      "name",
    ]);
    const object = args[0] === "namespace" ? `namespace ${args[1]}` : args[0];
    if (result.exitCode !== 0) {
      return yield* fail(
        `cannot check whether ${object} already exists (kubectl status ${result.exitCode})`
      );
    }
    if (result.stdout !== "") {
      return yield* fail(
        `${object} already exists; refusing a non-disposable cluster`
      );
    }
  }
  return yield* use;
});

export const buildAndLoad = Effect.gen(function* () {
  yield* Console.log("==> build and load Console image");
  yield* external("docker", [
    "build",
    "-f",
    "apps/console/Dockerfile",
    "-t",
    image,
    ".",
  ]);
  yield* Console.log("==> load Console image into disposable Kind cluster");
  yield* external("kind", ["load", "docker-image", image, "--name", cluster]);
});

export const createNamespaces = Effect.fnUntraced(function* (
  kubectl: ReturnType<typeof consoleKubectl>,
  kindOwnsCleanup: boolean
) {
  const ignore = (args: readonly string[]) =>
    kubectl(args, { timeoutMs: 315_000 }).pipe(Effect.ignore);
  const cleanConsole = Effect.gen(function* () {
    yield* ignore([
      "delete",
      "pod",
      pod,
      watchFixture,
      "-n",
      namespace,
      "--ignore-not-found",
      "--wait=true",
    ]);
    yield* ignore([
      "delete",
      "secret",
      authSecret,
      "-n",
      namespace,
      "--ignore-not-found",
    ]);
    yield* ignore([
      "delete",
      "clusterrolebinding/console-reader",
      "clusterrole/console-reader",
      "clusterrole/console-logs",
      "--ignore-not-found",
    ]);
    yield* ignore([
      "delete",
      "serviceaccount",
      "console",
      "-n",
      namespace,
      "--ignore-not-found",
    ]);
    yield* ignore([
      "delete",
      "namespace",
      namespace,
      "--ignore-not-found",
      "--wait=true",
    ]);
  });
  yield* Effect.acquireRelease(
    kubectl(["create", "namespace", namespace]),
    () => (kindOwnsCleanup ? Effect.void : cleanConsole)
  );
  yield* Effect.acquireRelease(
    kubectl(["create", "namespace", "sandbox"]),
    () =>
      kindOwnsCleanup
        ? Effect.void
        : ignore([
            "delete",
            "namespace",
            "sandbox",
            "--ignore-not-found",
            "--wait=true",
          ])
  );
});
