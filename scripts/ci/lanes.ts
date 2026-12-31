import { tmpdir } from "node:os";
import nodePath from "node:path";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Data, Effect, Option, Schema, Stream } from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import { isMain, setExitCode } from "./gate-cli.ts";

type Command = readonly [program: string, ...args: string[]];

interface Lane {
  readonly name: string;
  readonly commands: readonly Command[];
}

class UnknownLaneSet extends Data.TaggedError("UnknownLaneSet")<{
  readonly message: string;
}> {}

export const typescriptFixtureSuites = [
  "apps/shared",
  "deploy/image-policy",
  "deploy/policies",
  "deploy/t3code-desktop/node-profiles",
  "deploy/tailscale",
  "deploy/work-t3code",
  "render",
  "tools/apps-iac",
  "tools/ghcr-retention",
  "tools/new-job",
  "tools/postgres-ops",
  "tools/skills",
  "tools/t3code",
  "tools/workspace",
] as const;

export type FixtureSuite = (typeof typescriptFixtureSuites)[number];

// These share one Vitest process, so its worker pool balances their files.
const unifiedSuites = [
  "deploy/image-policy",
  "deploy/policies",
  "deploy/tailscale",
  "tools/apps-iac",
  "tools/new-job",
  "tools/t3code",
  "tools/workspace",
] as const satisfies readonly FixtureSuite[];

export const rootTestFixtureProjects = new Set<FixtureSuite>([
  "deploy/image-policy",
  "tools/apps-iac",
  "tools/new-job",
  "tools/t3code",
  "tools/workspace",
]);

// The runner image already has most of these, and `apt-get update` alone can
// take 30 seconds on a slow mirror.
const installStorageTools: Command = [
  "sh",
  "-c",
  "{ command -v setfacl && command -v setfattr && command -v rsync; } >/dev/null || sudo apt-get install -y acl attr rsync || { sudo apt-get update && sudo apt-get install -y acl attr rsync; }",
];

const ensurePostgres: Command = [
  "sh",
  "-ec",
  `check_postgres() (
    if ! command -v initdb >/dev/null && pg_bin="$(pg_config --bindir)"; then
      export PATH="$pg_bin:$PATH"
    fi
    for tool in initdb pg_ctl psql; do "$tool" --version || exit; done
  )
  if check_postgres >/dev/null 2>&1; then
    check_postgres
  else
    sudo apt-get update
    sudo apt-get install -y postgresql
    check_postgres
  fi`,
];

export const typescriptLanes = (
  selected: ReadonlySet<FixtureSuite> = new Set(typescriptFixtureSuites),
  rootTestsPassed = false,
  passedWorkspaces: readonly string[] = []
): Lane[] => {
  const when = (suite: FixtureSuite, ...commands: Command[]) =>
    selected.has(suite) ? commands : [];
  const projects = unifiedSuites.filter(
    (suite) =>
      selected.has(suite) &&
      !(rootTestsPassed && rootTestFixtureProjects.has(suite)) &&
      !(suite === "tools/apps-iac" && passedWorkspaces.includes(suite))
  );
  return [
    {
      commands: [
        ...when(
          "deploy/work-t3code",
          installStorageTools,
          ["npx", "effect-tsgo", "tsc", "-p", "deploy/work-t3code/src"],
          ["npx", "vitest", "run", "--root", "deploy/work-t3code"]
        ),
        ...when(
          "deploy/t3code-desktop/node-profiles",
          [
            "npx",
            "effect-tsgo",
            "tsc",
            "-p",
            "deploy/t3code-desktop/node-profiles",
          ],
          [
            "npx",
            "vitest",
            "run",
            "--root",
            "deploy/t3code-desktop/node-profiles",
          ]
        ),
      ],
      name: "Host storage and desktop profile fixtures",
    },
    {
      commands: [
        ...(rootTestsPassed
          ? []
          : when("apps/shared", [
              "node_modules/.bin/vitest",
              "run",
              "--project",
              "shared",
              "apps/shared/tests/work-resource-guard.test.ts",
            ])),
        ...when("tools/skills", [
          "npm",
          "--prefix",
          "tools/skills",
          "run",
          "build",
        ]),
      ],
      name: "Shared resource guard and skills build",
    },
    {
      commands:
        projects.length > 0
          ? [
              [
                "node_modules/.bin/vitest",
                "run",
                "--config",
                "scripts/ci/fixtures.vitest.config.ts",
                ...projects.flatMap((project) => ["--project", project]),
              ] as const,
            ]
          : [],
      name: "Vitest fixture projects",
    },
    {
      commands: when("tools/postgres-ops", [
        "npm",
        "--prefix",
        "tools/postgres-ops",
        "test",
        ...(rootTestsPassed
          ? ["--", "--exclude", "src/pitr-drill.test.ts"]
          : []),
      ]),
      name: "Postgres ops fixture tests",
    },
    {
      commands: when("tools/ghcr-retention", [
        "npm",
        "--prefix",
        "tools/ghcr-retention",
        "test",
      ]),
      name: "GHCR retention fixtures",
    },
    {
      commands: when(
        "render",
        [
          "node_modules/.bin/effect-tsgo",
          "tsc",
          "-p",
          "deploy/tsconfig.render-tests.json",
        ],
        [
          "node",
          "--test",
          "deploy/eso/tests/render.test.ts",
          "deploy/work-t3code-desktop/tests/render.test.ts",
        ]
      ),
      name: "Node render fixture tests",
    },
  ].filter((lane) => lane.commands.length > 0);
};

const photosWorkspaceLane: Lane = {
  commands: [["npm", "test", "-w", "apps/photos"]],
  name: "Photos TypeScript fixtures",
};

export const fixtureLanes = {
  "photos-fixtures": [
    photosWorkspaceLane,
    {
      commands: [
        ensurePostgres,
        [
          "node_modules/.bin/effect-tsgo",
          "tsc",
          "-p",
          "deploy/photos/tests",
          "--noEmit",
        ],
        ["node", "--test", "deploy/photos/tests/link-policy.test.ts"],
      ],
      name: "Photos link policy fixture",
    },
    {
      commands: [
        [
          "node_modules/.bin/vitest",
          "run",
          "--root",
          "deploy/photos",
          "--exclude",
          "**/link-policy.test.ts",
        ],
      ],
      name: "Photos boundary fixtures",
    },
  ],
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
  "typescript-fixtures": typescriptLanes(),
} as const satisfies Record<string, readonly Lane[]>;

const isFixtureSuite = (name: string): name is FixtureSuite =>
  (typescriptFixtureSuites as readonly string[]).includes(name);

// An empty selection means the workflow could not narrow the run.
export const parseSuiteSelection = Effect.fnUntraced(
  function* parseSuiteSelection(selection = "") {
    if (selection === "" || selection === "all") {
      return new Set<FixtureSuite>(typescriptFixtureSuites);
    }
    const names = selection.split(",");
    const known = names.filter(isFixtureSuite);
    if (known.length !== names.length) {
      return yield* new UnknownLaneSet({
        message: `Unknown TypeScript fixture suite in: ${selection}`,
      });
    }
    return new Set<FixtureSuite>(known);
  }
);

const runCommand = Effect.fnUntraced(function* runCommand([
  program,
  ...args
]: Command) {
  const spawner = yield* ChildProcessSpawner;
  const child = yield* spawner.spawn(
    ChildProcess.make(program, args, {
      env: {
        // Many fixtures start Node subprocesses that compile the same modules.
        NODE_COMPILE_CACHE:
          process.env["NODE_COMPILE_CACHE"] ||
          nodePath.join(tmpdir(), "node-compile-cache"),
      },
      extendEnv: true,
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

const decodePassedWorkspaces = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.String))
);

export const selectFixtureLanes = (
  set?: string,
  selection?: string,
  rootTestsPassed = false,
  passedWorkspaces?: string
) => {
  switch (set) {
    case "typescript-fixtures": {
      return parseSuiteSelection(selection).pipe(
        Effect.map((selected) =>
          typescriptLanes(
            selected,
            rootTestsPassed,
            Option.getOrElse(decodePassedWorkspaces(passedWorkspaces), () => [])
          )
        )
      );
    }
    case "photos-fixtures": {
      return Effect.succeed(
        fixtureLanes[set].filter(
          (lane) => !rootTestsPassed || lane !== photosWorkspaceLane
        )
      );
    }
    case "shell-fixtures": {
      return Effect.succeed(fixtureLanes[set]);
    }
    default: {
      return Effect.fail(
        new UnknownLaneSet({
          message:
            "Expected typescript-fixtures, photos-fixtures or shell-fixtures",
        })
      );
    }
  }
};

export const runFixtureLanes = (
  set?: string,
  selection?: string,
  rootTestsPassed = false,
  passedWorkspaces?: string
) =>
  selectFixtureLanes(set, selection, rootTestsPassed, passedWorkspaces).pipe(
    Effect.flatMap(runLanes)
  );

if (isMain(import.meta.url)) {
  NodeRuntime.runMain(
    runFixtureLanes(
      process.argv[2],
      process.env.CI_FIXTURE_SUITES,
      process.env.CI_ROOT_TESTS_PASSED === "1",
      process.env.CI_PASSED_WORKSPACES
    ).pipe(Effect.flatMap(setExitCode), Effect.provide(NodeServices.layer))
  );
}
