import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Data, Effect, Stream } from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import { isMain, setExitCode } from "./gate-cli.ts";

type Command = readonly [program: string, ...args: string[]];

interface Lane {
  readonly name: string;
  readonly commands: readonly Command[];
}

const vitestRoot = (root: string): Command => [
  "node_modules/.bin/vitest",
  "run",
  "--root",
  root,
];

export const fixtureLanes = {
  "shell-fixtures": [
    {
      commands: [
        ["npm", "--prefix", "tools/skills", "run", "typecheck"],
        ["npm", "--prefix", "tools/skills", "test"],
      ],
      name: "Skills-sync checks",
    },
    {
      commands: [["./scripts/run-shell-fixtures.sh"]],
      name: "Shell fixture tests",
    },
  ],
  "typescript-fixtures": [
    {
      commands: [
        ["sudo", "apt-get", "update"],
        ["sudo", "apt-get", "install", "-y", "acl", "attr", "rsync"],
        ["npx", "effect-tsgo", "tsc", "-p", "deploy/work-t3code/src"],
        [
          "npx",
          "effect-tsgo",
          "tsc",
          "-p",
          "deploy/t3code-desktop/node-profiles",
        ],
        ["npx", "vitest", "run", "--root", "deploy/work-t3code"],
        [
          "npx",
          "vitest",
          "run",
          "--root",
          "deploy/t3code-desktop/node-profiles",
        ],
      ],
      name: "Host storage and desktop profile fixtures",
    },
    {
      commands: [
        [
          "node_modules/.bin/vitest",
          "run",
          "--project",
          "factory-orchestrator",
          "apps/factory/orchestrator/tests/worker-job.test.ts",
          "apps/factory/orchestrator/tests/tick-cli.test.ts",
        ],
        [
          "node_modules/.bin/vitest",
          "run",
          "--project",
          "factory-worker",
          "--project",
          "shared",
          "apps/factory/worker/tests/context-eval.test.ts",
          "apps/factory/worker/tests/prepare.test.ts",
          "apps/shared/tests/work-resource-guard.test.ts",
        ],
        ["npm", "--prefix", "tools/skills", "run", "build"],
        [
          "node",
          "--test",
          "apps/factory/worker/tests/brief-validation.test.ts",
          "apps/factory/worker/tests/entrypoint.test.ts",
        ],
        ...[
          "deploy/image-policy",
          "deploy/policies",
          "deploy/tailscale",
          "tools/apps-iac",
          "tools/new-job",
          "tools/t3code",
          "tools/workspace",
        ].map(vitestRoot),
      ],
      name: "TypeScript fixture tests",
    },
    {
      commands: [["npm", "--prefix", "tools/postgres-ops", "test"]],
      name: "Postgres ops fixture tests",
    },
  ],
} as const satisfies Record<string, readonly Lane[]>;

class UnknownLaneSet extends Data.TaggedError("UnknownLaneSet")<{
  readonly message: string;
}> {}

const runCommand = Effect.fnUntraced(function* runCommand([
  program,
  ...args
]: Command) {
  const spawner = yield* ChildProcessSpawner;
  const child = yield* spawner.spawn(
    ChildProcess.make(program, args, {
      forceKillAfter: "2 seconds",
      stderr: "pipe",
      stdout: "pipe",
    })
  );
  return yield* Effect.all(
    {
      exitCode: child.exitCode,
      output: child.all.pipe(Stream.decodeText(), Stream.mkString),
    },
    { concurrency: "unbounded" }
  );
}, Effect.scoped);

const runLane = Effect.fnUntraced(function* runLane(lane: Lane) {
  const output: string[] = [];
  for (const command of lane.commands) {
    const result = yield* Effect.result(runCommand(command));
    if (result._tag === "Failure") {
      output.push(`Failed to run ${command.join(" ")}: ${result.failure}\n`);
      return { exitCode: 1, name: lane.name, output };
    }
    output.push(result.success.output);
    if (result.success.exitCode !== 0) {
      return { exitCode: result.success.exitCode, name: lane.name, output };
    }
  }
  return { exitCode: 0, name: lane.name, output };
});

export const runLanes = Effect.fnUntraced(function* runLanes(
  lanes: readonly Lane[]
) {
  const results = yield* Effect.forEach(lanes, runLane, {
    concurrency: "unbounded",
  });
  let exitCode = 0;
  for (const result of results) {
    yield* Console.log(`::group::${result.name}`);
    for (const output of result.output) {
      if (output) {
        yield* Console.log(output.replace(/\n$/u, ""));
      }
    }
    yield* Console.log("::endgroup::");
    if (result.exitCode !== 0) {
      yield* Console.log(
        `::error::${result.name} failed (exit ${result.exitCode})`
      );
      exitCode ||= result.exitCode;
    }
  }
  return exitCode;
});

export const runFixtureLanes = (set?: string) =>
  set === "typescript-fixtures" || set === "shell-fixtures"
    ? runLanes(fixtureLanes[set])
    : Effect.fail(
        new UnknownLaneSet({
          message: "Expected typescript-fixtures or shell-fixtures",
        })
      );

if (isMain(import.meta.url)) {
  NodeRuntime.runMain(
    runFixtureLanes(process.argv[2]).pipe(
      Effect.flatMap(setExitCode),
      Effect.provide(NodeServices.layer)
    )
  );
}
