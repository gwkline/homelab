#!/usr/bin/env node
import { accessSync, constants, statSync } from "node:fs";
import { parseArgs } from "node:util";

import { NodeServices } from "@effect/platform-node";
import { ProcessLive } from "@homelab/process/live";
import { Console, Effect, Layer } from "effect";

import { census } from "./census.ts";
import { DesktopHttps } from "./desktop-https.ts";
import { desktopOff, isCoreRoute } from "./desktop-off.ts";
import type { CoreRoute } from "./desktop-off.ts";
import { DrillError, invalidDataMessage } from "./errors.ts";
import type { DrillArgs } from "./timeline.ts";
import { drill, emit, HttpProbe } from "./timeline.ts";

const kubeconfigMessage =
  "set KUBECONFIG explicitly to a readable kubeconfig file for the intended cluster";
const commands = {
  census: "census",
  "desktop-off": "desktop-off [core-app ...]",
  node: "node <node> <namespace> <selector> <url> [--timeout SECONDS]",
  pod: "pod <namespace> <selector> <url> [--timeout SECONDS] --confirm-delete",
};
const usage = `expected ${commands.census}, ${commands.pod}, ${commands.node}, or ${commands["desktop-off"]}`;
const isHelp = (argument: string | undefined) =>
  argument === "-h" || argument === "--help";

const help = ([mode, ...args]: readonly string[]) => {
  if (isHelp(mode)) {
    return "usage: failover-drill [-h|--help] {census,pod,node,desktop-off}";
  }
  if (
    mode !== "census" &&
    mode !== "pod" &&
    mode !== "node" &&
    mode !== "desktop-off"
  ) {
    return null;
  }
  for (const arg of args) {
    if (arg === "--") {
      break;
    }
    if (isHelp(arg)) {
      return `usage: failover-drill ${commands[mode]} [-h|--help]`;
    }
  }
  return null;
};

const readableKubeconfig = (path: string | undefined) => {
  if (!path) {
    return false;
  }
  try {
    if (!statSync(path).isFile()) {
      return false;
    }
    accessSync(path, constants.R_OK);
    return true;
  } catch {
    return false;
  }
};

const readOptions = (mode: "pod" | "node", args: readonly string[]) =>
  parseArgs({
    allowPositionals: true,
    args: [...args],
    options: {
      ...(mode === "pod" ? { "confirm-delete": { type: "boolean" } } : {}),
      timeout: { default: "600", type: "string" },
    },
  });

const validUrl = (url: string) => {
  const parsed = URL.parse(url);
  const authority = /^https?:\/\/(?<host>[^/?#\\]*)/iu.exec(url)?.groups?.host;
  return (
    parsed &&
    authority &&
    !authority.includes("@") &&
    (parsed.protocol === "http:" || parsed.protocol === "https:") &&
    parsed.hostname &&
    !parsed.username &&
    !parsed.password
  );
};

const positiveTimeout = (seconds: string) => {
  const timeout = Number(seconds);
  return /^\+?\d+$/u.test(seconds) &&
    Number.isSafeInteger(timeout) &&
    timeout > 0
    ? timeout
    : null;
};

const decodeDrillArgs = Effect.fnUntraced(function* decodeDrillArgs(
  mode: "pod" | "node",
  args: readonly string[]
): Effect.fn.Return<DrillArgs, DrillError> {
  const { positionals, values } = yield* Effect.try({
    catch: () => new DrillError({ message: usage }),
    try: () => readOptions(mode, args),
  });
  if (mode === "pod" && !values["confirm-delete"]) {
    return yield* new DrillError({ message: "pod requires --confirm-delete" });
  }
  const [node, ...rest] = positionals;
  const [namespace, selector, url, ...extra] =
    mode === "node" ? rest : positionals;
  if (
    namespace === undefined ||
    selector === undefined ||
    url === undefined ||
    extra.length > 0
  ) {
    return yield* new DrillError({ message: usage });
  }
  if (!validUrl(url)) {
    return yield* new DrillError({
      message: "URL must be HTTP(S) without embedded credentials",
    });
  }
  const timeout = positiveTimeout(values.timeout ?? "600");
  if (timeout === null || !selector.trim()) {
    return yield* new DrillError({
      message: "timeout must be positive and selector must not be empty",
    });
  }
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u.test(namespace)) {
    return yield* new DrillError({ message: "invalid namespace" });
  }
  if (mode === "node") {
    if (!node || !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/u.test(node)) {
      return yield* new DrillError({ message: "invalid node name" });
    }
    return { mode, namespace, node, selector, timeout, url };
  }
  return { mode, namespace, selector, timeout, url };
});

const decodeArgs = Effect.fnUntraced(function* decodeArgs([
  mode,
  ...args
]: readonly string[]): Effect.fn.Return<
  | DrillArgs
  | { readonly mode: "census" }
  | { readonly mode: "desktop-off"; readonly routes: readonly CoreRoute[] },
  DrillError
> {
  if (mode === "census" && args.length === 0) {
    return { mode };
  }
  if (mode === "desktop-off" && args.every(isCoreRoute)) {
    return { mode, routes: [...new Set(args)] };
  }
  if (mode === "pod" || mode === "node") {
    return yield* decodeDrillArgs(mode, args);
  }
  return yield* new DrillError({ message: usage });
});

const runtime = Layer.mergeAll(
  ProcessLive.pipe(Layer.provide(NodeServices.layer)),
  HttpProbe.layer,
  DesktopHttps.layer
);

const run = Effect.fnUntraced(function* run(
  kubeconfig: string | undefined,
  argv: readonly string[]
) {
  const helpText = help(argv);
  if (helpText !== null) {
    yield* Console.log(helpText);
    return 0;
  }
  if (!kubeconfig || !readableKubeconfig(kubeconfig)) {
    yield* Console.error(`FAIL: ${kubeconfigMessage}`);
    return 2;
  }
  const args = yield* decodeArgs(argv);
  if (args.mode === "desktop-off") {
    const result = yield* desktopOff(kubeconfig, args.routes);
    yield* emit(result);
    if (result.status === "healthy") {
      return 0;
    }
    return result.status === "api-unreachable" ? 3 : 1;
  }
  yield* args.mode === "census"
    ? census(kubeconfig).pipe(Effect.flatMap(emit))
    : drill(kubeconfig, args);
  return 0;
});

const fail = (message: string) =>
  Console.error(`FAIL: ${message}`).pipe(Effect.as(1));
process.exitCode = await Effect.runPromise(
  run(process.env.KUBECONFIG, process.argv.slice(2)).pipe(
    Effect.provide(runtime),
    Effect.catch((error) => fail(error.message)),
    Effect.catchDefect(() => fail(invalidDataMessage))
  )
);
