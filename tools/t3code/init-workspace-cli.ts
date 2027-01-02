#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
import { realpathSync } from "node:fs";
import { constants } from "node:os";
import { pathToFileURL } from "node:url";

import { NodeServices } from "@effect/platform-node";
import { runMain } from "@effect/platform-node/NodeRuntime";
import { ProcessLive } from "@homelab/process/live";
import {
  Cause,
  Console,
  Data,
  Duration,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Runtime,
} from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import { AgentStateIOLive } from "./agent-state-io.ts";
import type { InitSettings } from "./init-workspace.ts";
import {
  decodeInitEnvironment,
  DEFAULT_HOME_DIR,
  initialiseWorkspace,
  saveWorkspaceState,
} from "./init-workspace.ts";
import { reportStorage } from "./storage-diagnostics.ts";
import { configureWorkspace, linkSkills } from "./workspace-config.ts";

const inherited = {
  detached: false,
  stderr: "inherit",
  stdout: "inherit",
} as const;
const diagnostics = "--work-storage-diagnostics";
const workScratch = () =>
  process.env.WORK_RESOURCE_GUARD === "1" &&
  process.env.WORK_RESOURCE_SCOPE === "work"
    ? process.env.WORK_SCRATCH_DIR
    : undefined;
const guard = "/usr/local/bin/work-resource-guard";
const shimDirectory = "/tmp/work-resource-guard";
const signalNumbers: Readonly<Record<string, number | undefined>> =
  constants.signals;
const services = Layer.mergeAll(
  ProcessLive.pipe(Layer.provide(NodeServices.layer)),
  NodeServices.layer,
  AgentStateIOLive
);

class GuardStartupError extends Data.TaggedError("GuardStartupError")<{
  readonly message: string;
}> {}

const superviseWork = Effect.gen(function* installGuard() {
  if (
    process.env.WORK_RESOURCE_GUARD !== "1" ||
    process.env.WORK_RESOURCE_SCOPE !== "work"
  ) {
    return;
  }
  if (process.env.WORK_GUARD_SUPERVISED !== "1") {
    const [, script, ...args] = process.argv;
    const entrypoint = script?.startsWith("/$bunfs/")
      ? process.execPath
      : script;
    const { execve } = process;
    if (!entrypoint || !execve) {
      return yield* new GuardStartupError({
        message: "cannot start the work resource guard",
      });
    }
    const fs = yield* FileSystem.FileSystem;
    yield* fs.access(guard);
    yield* Effect.sync(() => {
      process.env.WORK_GUARD_SUPERVISED = "1";
      execve(guard, [guard, "run", "--", entrypoint, ...args], process.env);
    });
  }
  const spawner = yield* ChildProcessSpawner;
  const code = yield* spawner.exitCode(
    ChildProcess.make("/usr/local/bin/install-work-build-shims", [], inherited)
  );
  if (code !== 0) {
    return yield* new GuardStartupError({
      message: "cannot install work build shims",
    });
  }
  yield* Effect.sync(() => {
    process.env.WORK_GUARD_COMMAND_MAP = `${shimDirectory}/commands.json`;
    process.env.PATH = `${shimDirectory}/bin:${process.env.PATH ?? ""}`;
  });
});

const serve = Effect.fnUntraced(function* serveWorkspace(
  settings: InitSettings,
  savesEnabled: boolean
) {
  const spawner = yield* ChildProcessSpawner;
  yield* Console.log("[t3code] starting server on 0.0.0.0:3773");
  if (
    process.env.WORK_RESOURCE_SCOPE === "work" &&
    process.env.DOCKER_VM_HOST
  ) {
    yield* spawner
      .spawn(
        ChildProcess.make("/usr/local/lib/docker-port-client", [], {
          ...inherited,
          forceKillAfter: "2 seconds",
        })
      )
      .pipe(
        Effect.asVoid,
        Effect.catch(() =>
          Console.error("[t3code] WARNING: Docker port proxy could not start")
        )
      );
  }

  const save = saveWorkspaceState(settings, savesEnabled).pipe(
    Effect.tap((outcome) =>
      outcome === "failed"
        ? Console.error("[t3code] WARNING: agent-state save failed")
        : Effect.void
    ),
    Effect.uninterruptible
  );
  const interval = Number(process.env.AGENT_STATE_SAVE_INTERVAL || 120);
  return yield* Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* waitForServer() {
      const server = yield* spawner.spawn(
        ChildProcess.make(
          "t3",
          ["serve", "--host", "0.0.0.0", "--port", "3773"],
          inherited
        )
      );
      if (workScratch()) {
        const [, script] = process.argv;
        const args = script?.startsWith("/$bunfs/") || !script ? [] : [script];
        yield* spawner
          .exitCode(
            ChildProcess.make(
              "/usr/bin/nice",
              [
                "-n",
                "19",
                "/usr/bin/ionice",
                "-c",
                "3",
                process.execPath,
                ...args,
                diagnostics,
              ],
              { ...inherited, forceKillAfter: "100 millis", stderr: "ignore" }
            )
          )
          .pipe(Effect.timeout("1 second"), Effect.ignore, Effect.forkScoped);
      }
      const saver =
        savesEnabled && Number.isSafeInteger(interval) && interval > 0
          ? yield* Effect.sleep(Duration.seconds(interval)).pipe(
              Effect.andThen(save),
              Effect.forever,
              Effect.interruptible,
              Effect.forkScoped
            )
          : undefined;
      if (saver) {
        yield* Console.log(
          `[t3code] agent-state saves every ${interval}s and on shutdown (${settings.stateDir})`
        );
      }
      const status = yield* restore(server.exitStatus).pipe(
        Effect.onExit(() =>
          Effect.gen(function* stopServer() {
            if (saver) {
              yield* Fiber.interrupt(saver);
            }
            // Save while t3 is alive, then wait for it to flush any final writes.
            if (
              yield* server.isRunning.pipe(Effect.orElseSucceed(() => false))
            ) {
              yield* save;
              yield* server.kill().pipe(Effect.ignore);
            }
            yield* save;
          })
        )
      );
      return status._tag === "Exited"
        ? status.code
        : 128 + (signalNumbers[status.signal] ?? 0);
    })
  );
});

const main = Effect.gen(function* run() {
  yield* superviseWork;
  const settings = yield* decodeInitEnvironment(process.env);
  const state = yield* initialiseWorkspace(settings, linkSkills(settings));
  for (const line of state.repositoryLines) {
    yield* Console.log(line);
  }
  yield* configureWorkspace(settings);
  const code = yield* serve(settings, state.savesEnabled);
  yield* Effect.sync(() => {
    process.exitCode = code;
  });
}).pipe(Effect.scoped, Effect.provide(services));

if (
  import.meta.main === true ||
  (process.argv[1] &&
    !process.argv[1].startsWith("/$bunfs/") &&
    pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url)
) {
  let program = main;
  if (process.argv[2] === diagnostics) {
    const scratch = workScratch();
    program = scratch
      ? reportStorage(process.env.HOME || DEFAULT_HOME_DIR, scratch)
      : Effect.void;
  }
  runMain(program, {
    disableErrorReporting: true,
    teardown: (exit, onExit) => {
      if (Exit.isFailure(exit)) {
        if (Cause.hasInterruptsOnly(exit.cause)) {
          return onExit(143);
        }
        console.error("[t3code] ERROR: workspace startup or server failed");
      }
      return Runtime.defaultTeardown(exit, onExit);
    },
  });
}
