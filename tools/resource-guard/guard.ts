import { randomBytes } from "node:crypto";

import { Effect, Option, Schema } from "effect";

import {
  buildEnvironment,
  decodeConfigFromEnv,
  enabled,
  LOCK_OWNER_ENV,
  log,
  ModeSchema,
  REFUSED,
  readonlyCommand,
  scratchEnvironment,
  ToolSchema,
} from "./config.ts";
import type { Config, Environment, Tool } from "./config.ts";
import {
  availableBytes,
  closeLock,
  descendantGroups,
  execCommand,
  flock,
  inheritedLock,
  openLock,
  sendSignal,
  shellStatus,
  startChild,
  writeOwner,
} from "./linux.ts";
import type { Argument, Child, Command, Probe, Signal } from "./linux.ts";
import { scratchUnavailable, validateScratch } from "./scratch.ts";

const sleep = (seconds: number) =>
  Effect.sleep(Math.min(seconds * 1000, 2_147_483_647));

export const hasSpace = Effect.fnUntraced(function* hasSpace(
  config: Config,
  threshold: number,
  probe: Probe = availableBytes
) {
  const result = yield* Effect.option(
    Effect.tryPromise(() => Promise.resolve(probe(config.path)))
  );
  if (Option.isNone(result)) {
    log("filesystem statistics unavailable; refusing work");
    return false;
  }
  return result.value >= threshold;
});

const termination = Effect.acquireRelease(
  Effect.sync(() => {
    let signal: Signal | undefined;
    const term = () => {
      signal = "SIGTERM";
    };
    const interrupt = () => {
      signal = "SIGINT";
    };
    process.on("SIGTERM", term);
    process.on("SIGINT", interrupt);
    return {
      restore: () => {
        process.off("SIGTERM", term);
        process.off("SIGINT", interrupt);
      },
      signal: () => signal,
    };
  }),
  ({ restore }) => Effect.sync(restore)
);

const stopGroup = Effect.fnUntraced(function* stopGroup(
  child: Child,
  config: Config,
  signal: Signal = "SIGTERM",
  gracefulLeader = false
) {
  const groups = yield* Effect.promise(() => descendantGroups(child.pid));
  for (const group of groups) {
    if (!gracefulLeader || group !== child.pid) {
      sendSignal(-group, signal);
    }
  }
  if (gracefulLeader && child.result() === undefined) {
    sendSignal(child.pid, signal);
  }
  const deadline = performance.now() + config.graceSeconds * 1000;
  while (
    performance.now() < deadline &&
    [...groups].some((group) => sendSignal(-group, 0))
  ) {
    yield* sleep(
      Math.min(0.05, Math.max(0, deadline - performance.now()) / 1000)
    );
  }
  for (const group of groups) {
    sendSignal(-group, "SIGKILL");
  }
  yield* Effect.promise(() => child.finished);
});

const monitor = Effect.fnUntraced(function* monitor(
  command: Command,
  config: Config,
  env: Environment,
  state: () => Signal | undefined,
  probe: Probe,
  gracefulLeader = false
) {
  const pending = state();
  if (pending) {
    return shellStatus(null, pending);
  }
  if (!(yield* hasSpace(config, config.startBytes, probe))) {
    return REFUSED;
  }

  return yield* Effect.scoped(
    Effect.gen(function* watchChild() {
      let stopped = false;
      const child = yield* Effect.acquireRelease(
        Effect.option(Effect.tryPromise(() => startChild(command, env))),
        (launched) =>
          Option.isSome(launched) && !stopped
            ? stopGroup(launched.value, config)
            : Effect.void
      );
      if (Option.isNone(child)) {
        log("command could not be started");
        return 127;
      }
      while (true) {
        const signal = state();
        if (signal) {
          yield* stopGroup(child.value, config, signal, gracefulLeader);
          stopped = true;
          return shellStatus(null, state() ?? signal);
        }
        const status = child.value.result();
        if (status !== undefined) {
          return status;
        }
        if (!(yield* hasSpace(config, config.stopBytes, probe))) {
          log("headroom below stop threshold; terminating process group");
          yield* stopGroup(child.value, config, "SIGTERM", gracefulLeader);
          stopped = true;
          return REFUSED;
        }
        yield* sleep(config.pollSeconds);
      }
    })
  );
});

export const supervise = Effect.fnUntraced(function* supervise(
  command: Command,
  config: Config,
  env: Environment = process.env,
  probe: Probe = availableBytes
) {
  return yield* Effect.scoped(
    Effect.gen(function* waitForHeadroom() {
      const { signal } = yield* termination;
      let logged = false;
      let pending = signal();
      while (!pending) {
        if (yield* hasSpace(config, config.startBytes, probe)) {
          log("launch headroom available; starting server");
          return yield* monitor(command, config, env, signal, probe, true);
        }
        if (!logged) {
          log("server paused; waiting for launch headroom");
          logged = true;
        }
        yield* sleep(config.pollSeconds);
        pending = signal();
      }
      return shellStatus(null, pending);
    })
  );
});

export const serializedBuild = Effect.fnUntraced(function* serializedBuild(
  command: Command,
  config: Config,
  env: Environment = process.env,
  probe: Probe = availableBytes,
  checkAncestor: typeof inheritedLock = inheritedLock
) {
  return yield* Effect.scoped(
    Effect.gen(function* withLock() {
      const { signal } = yield* termination;
      const buildEnv = buildEnvironment(env);
      const lock = yield* Effect.acquireRelease(
        Effect.option(Effect.try(() => openLock(config.lockPath))),
        (fd) =>
          Option.isSome(fd)
            ? Effect.sync(() => closeLock(fd.value))
            : Effect.void
      );
      if (Option.isNone(lock)) {
        log("build lock unavailable; refusing work");
        return REFUSED;
      }
      const fd = lock.value;
      return yield* Effect.gen(function* useSlot() {
        const inherited = yield* Effect.tryPromise(() =>
          checkAncestor(buildEnv, fd)
        );
        if (inherited === undefined) {
          log("nested build ancestry unavailable; refusing work");
          return REFUSED;
        }
        if (inherited) {
          log("nested build shares ancestor serialization and monitoring");
          return (yield* hasSpace(config, config.startBytes, probe))
            ? yield* execCommand(command, buildEnv)
            : REFUSED;
        }
        let logged = false;
        let pending = signal();
        while (!pending) {
          if (!(yield* hasSpace(config, config.startBytes, probe))) {
            log("insufficient launch headroom; refusing build");
            return REFUSED;
          }
          if (yield* Effect.try(() => flock(fd))) {
            break;
          }
          if (!logged) {
            log("waiting for shared build slot");
            logged = true;
          }
          yield* sleep(config.pollSeconds);
          pending = signal();
        }
        if (pending) {
          return shellStatus(null, pending);
        }
        const token = randomBytes(16).toString("hex");
        yield* Effect.try(() => writeOwner(fd, token));
        buildEnv[LOCK_OWNER_ENV] = token;
        log("build slot acquired");
        return yield* monitor(command, config, buildEnv, signal, probe);
      }).pipe(
        Effect.catch(() =>
          Effect.sync(() => {
            log("build lock operation failed; refusing work");
            return REFUSED;
          })
        )
      );
    })
  );
});

const isHelp = (arg: Argument | undefined) => arg === "--help" || arg === "-h";
const isMode = Schema.is(ModeSchema);
const isTool = Schema.is(ToolSchema);

const parseTool = (
  args: readonly Argument[]
): { tool: Tool; rest: readonly Argument[] } | undefined => {
  const [flag, name] = args;
  if (flag === "--tool") {
    if (isTool(name)) {
      return { rest: args.slice(2), tool: name };
    }
  } else if (typeof flag === "string" && flag.startsWith("--tool=")) {
    const tool = flag.slice("--tool=".length);
    if (isTool(tool)) {
      return { rest: args.slice(1), tool };
    }
  }
};

const superviseWithScratch = Effect.fnUntraced(function* superviseWithScratch(
  command: Command,
  config: Config,
  env: Environment
) {
  if (env.WORK_SCRATCH_DIR !== undefined) {
    const scratch = yield* Effect.option(
      validateScratch(env.WORK_SCRATCH_DIR, config.path)
    );
    if (Option.isNone(scratch)) {
      log(scratchUnavailable);
      return REFUSED;
    }
  }
  return yield* supervise(command, config, scratchEnvironment(env));
});

export const guard = Effect.fnUntraced(function* guard(
  argv: readonly Argument[],
  env: Environment
) {
  const [mode, ...args] = argv;
  if (
    (args.length === 0 && isHelp(mode)) ||
    (isMode(mode) && args.length === 1 && isHelp(args[0]))
  ) {
    process.stdout.write(
      "usage: work-resource-guard run -- COMMAND [ARGS...]\n       work-resource-guard build --tool TOOL -- COMMAND [ARGS...]\n"
    );
    return 0;
  }
  const build = mode === "build" ? parseTool(args) : undefined;
  if (!isMode(mode) || (mode === "build" && !build)) {
    log("expected run or build --tool TOOL");
    return 2;
  }
  const rest = build?.rest ?? args;
  const [name, ...commandArgs] = rest[0] === "--" ? rest.slice(1) : rest;
  if (name === undefined) {
    log("a real executable and its arguments are required after --");
    return 2;
  }
  const command: Command = [name, ...commandArgs];
  if (
    !enabled(env) ||
    (build && readonlyCommand(build.tool, commandArgs.map(String)))
  ) {
    return yield* execCommand(command, env);
  }
  const config = yield* Effect.option(decodeConfigFromEnv(env, mode));
  if (Option.isNone(config)) {
    log("invalid guard configuration; refusing work");
    return REFUSED;
  }
  return yield* mode === "run"
    ? superviseWithScratch(command, config.value, env)
    : serializedBuild(command, config.value, env);
});
