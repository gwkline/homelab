// Keep the single required CI check tied to the Console and fixture gates it promises.
import { deepStrictEqual } from "node:assert/strict";
import nodePath from "node:path";
import { isDeepStrictEqual } from "node:util";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import type { PlatformError } from "effect";
import { Console, Data, Effect, FileSystem, Schema } from "effect";
import YAML from "yaml";

import {
  homeRenderBases,
  loadWorkspaceScope,
  resolveBaseCommit,
} from "./ci-workspaces.ts";
import { isMain, setExitCode } from "./gate-cli.ts";
import { fixtureLanes } from "./lanes.ts";

const dictionary = Schema.Record(
  Schema.String,
  Schema.mutableKey(Schema.Unknown)
);
const mutableOptional = <S extends Schema.Constraint>(schema: S) =>
  Schema.mutableKey(Schema.optional(schema));
const stepSchema = Schema.Struct({
  "continue-on-error": mutableOptional(Schema.Unknown),
  env: mutableOptional(dictionary),
  id: Schema.optional(Schema.String),
  if: mutableOptional(Schema.Union([Schema.String, Schema.Boolean])),
  name: Schema.optional(Schema.String),
  run: mutableOptional(Schema.String),
  "timeout-minutes": mutableOptional(Schema.Unknown),
  uses: Schema.optional(Schema.String),
  with: Schema.optional(dictionary),
  "working-directory": Schema.optional(Schema.String),
});
const jobSchema = Schema.Struct({
  "continue-on-error": Schema.optional(Schema.Unknown),
  if: mutableOptional(Schema.Union([Schema.String, Schema.Boolean])),
  name: Schema.optional(Schema.String),
  needs: mutableOptional(
    Schema.Union([Schema.String, Schema.Array(Schema.String)])
  ),
  outputs: Schema.optional(dictionary),
  permissions: Schema.optional(dictionary),
  "runs-on": mutableOptional(Schema.String),
  steps: mutableOptional(Schema.mutable(Schema.Array(stepSchema))),
  strategy: Schema.optional(
    Schema.Struct({
      "fail-fast": Schema.optional(Schema.Unknown),
      matrix: Schema.optional(dictionary),
    })
  ),
  "timeout-minutes": Schema.optional(Schema.Unknown),
});
const jobsSchema = Schema.Record(Schema.String, jobSchema);
const workflowSchema = Schema.Struct({
  concurrency: mutableOptional(Schema.Unknown),
  jobs: Schema.optional(jobsSchema),
  on: Schema.optional(Schema.Unknown),
  "run-name": Schema.optional(Schema.String),
});
type Step = typeof stepSchema.Type;
type Job = typeof jobSchema.Type;
type Jobs = typeof jobsSchema.Type;
type Workflow = typeof workflowSchema.Type;
type WorkspaceSelector = (paths: readonly string[] | null) => {
  readonly console: boolean;
  readonly deployer: boolean;
  readonly knowledgePostgres: boolean;
  readonly photos: boolean;
  readonly photosRuntime: boolean;
  readonly renovate: boolean;
  readonly shellFixtures: boolean;
  readonly typescriptFixtures: boolean;
  readonly workspaces: "all" | readonly string[];
};

class CiGateFailure extends Data.TaggedError("CiGateFailure")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

const decodeYaml = (file: string, text: string) =>
  Effect.try({
    catch: (cause) =>
      new CiGateFailure({ cause, message: `cannot parse ${file}` }),
    try: (): unknown => YAML.parse(text),
  });

export const parseWorkflow = Effect.fnUntraced(function* parseWorkflow(
  file: string,
  text: string
) {
  return yield* Schema.decodeUnknownEffect(workflowSchema)(
    yield* decodeYaml(file, text)
  );
});

const kustomization = Schema.Struct({
  components: Schema.optional(Schema.Array(Schema.String)),
  resources: Schema.optional(Schema.Array(Schema.String)),
});

const maxJobTimeoutMinutes = 60;

export const jobTimeoutProblems = (file: string, { jobs = {} }: Workflow) => {
  const problems = [];
  for (const [job, config] of Object.entries(jobs)) {
    const timeout = config["timeout-minutes"];
    if (
      typeof timeout !== "number" ||
      !Number.isInteger(timeout) ||
      timeout < 1 ||
      timeout > maxJobTimeoutMinutes
    ) {
      problems.push(
        `${file}: ${job} must set timeout-minutes to an integer from 1 to ${maxJobTimeoutMinutes}`
      );
    }
  }
  return problems;
};

const kustomizedDirs = Effect.fnUntraced(function* kustomizedDirs(
  repo: string,
  directory: string
): Effect.fn.Return<
  string[],
  PlatformError.PlatformError | CiGateFailure | Schema.SchemaError,
  FileSystem.FileSystem
> {
  const fs = yield* FileSystem.FileSystem;
  const file = nodePath.join(repo, directory, "kustomization.yaml");
  const { components = [], resources = [] } = yield* Schema.decodeUnknownEffect(
    kustomization
  )(yield* decodeYaml(file, yield* fs.readFileString(file)));
  const directories: string[] = [];
  for (const entry of [...resources, ...components]) {
    const child = nodePath.posix.join(directory, entry);
    const childPath = nodePath.join(repo, child);
    if (
      (yield* fs.exists(childPath)) &&
      (yield* fs.stat(childPath)).type === "Directory"
    ) {
      directories.push(child, ...(yield* kustomizedDirs(repo, child)));
    }
  }
  return directories;
});

const installPinnedTools =
  'bun tools/fetch-pinned/src/main.ts install ci-tools --bindir "$RUNNER_TEMP/bin"';
const addToolsToPath = 'echo "$RUNNER_TEMP/bin" >> "$GITHUB_PATH"';
const photosOutput = `\${{ steps.scope.outputs.photos }}`;

const tsFixturesLane = "typescript-fixtures";
const tsFixtureRun = `node scripts/ci/lanes.ts ${tsFixturesLane}`;
const affectedTsFixtures = "steps.scope.outputs.typescript_fixtures != 'false'";
const sharedFixture = "apps/shared/tests/work-resource-guard.test.ts";
const sharedFixtureRunner = "node_modules/.bin/vitest run --project shared";
const migratedVitestFixtures = [[sharedFixtureRunner, sharedFixture]] as const;
const vitestFixtureSuites = [
  "deploy/image-policy",
  "deploy/policies",
  "deploy/tailscale",
  "deploy/work-t3code",
  "tools/apps-iac",
  "tools/new-job",
  "tools/t3code",
  "tools/workspace",
];

const tsFixtureCommandProblems = (commands: readonly string[]) => {
  const problems = [];
  for (const [runner, ...fixtures] of migratedVitestFixtures) {
    const args = new Set(
      commands.flatMap((line) => {
        const command = line.trim();
        return command.startsWith(`${runner} `)
          ? command.slice(runner.length).trim().split(/\s+/u)
          : [];
      })
    );
    for (const fixture of fixtures) {
      if (!args.has(fixture)) {
        problems.push(
          `${tsFixturesLane}: TypeScript fixtures must run ${fixture} with Vitest`
        );
      }
    }
  }
  const words = new Set(commands.flatMap((command) => command.split(/\s+/u)));
  for (const suite of vitestFixtureSuites) {
    if (!words.has(suite)) {
      problems.push(
        `${tsFixturesLane}: TypeScript fixtures must include ${suite}`
      );
    }
  }
  return problems;
};

const fixtureLaneCommands = (job: keyof typeof fixtureLanes) =>
  fixtureLanes[job].flatMap((lane) =>
    lane.commands.map((command) => command.join(" "))
  );
const tsFixtureCommands = fixtureLaneCommands(tsFixturesLane);
const photosFixtureStep = "node scripts/ci/lanes.ts photos-fixtures";
const rootTestsPassedEnv = 'CI_ROOT_TESTS_PASSED="$root_tests_passed"';
const passedWorkspacesEnv = 'CI_PASSED_WORKSPACES="$passed_workspaces"';
const unitFixtureRun = (command: string) =>
  `${rootTestsPassedEnv} ${command === tsFixtureRun ? `${passedWorkspacesEnv} ` : ""}${command} || status=$?`;
const photosFixtureScope = "steps.scope.outputs.photos != 'false'";
const fixtureToolsScope = `${photosFixtureScope} || ${affectedTsFixtures}`;
const shellFixtureStep = "node scripts/ci/lanes.ts shell-fixtures";
const skillsBuild = "npm --prefix tools/skills run build";

const fullSuiteScope = "steps.scope.outputs.workspaces == 'all'";
const workspaceOutput = `\${{ steps.scope.outputs.workspaces }}`;
const setupNode = "actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020";
// The repository's Actions allowlist excludes oven-sh/setup-bun, so Bun comes
// from its own npm lockfile.
const installBun = "./scripts/ci/install-bun.sh";
const workspaceScope = "steps.scope.outputs.workspaces != '[]'";
const frozenInstall = "bun install --frozen-lockfile --ignore-scripts";
const frozenRootInstall = `${frozenInstall} --filter homelab`;
const mainHistoryCondition = "github.ref == 'refs/heads/main'";
const mainHistoryFetch = 'git fetch --no-tags --unshallow origin "$GITHUB_SHA"';
const installDepsWithMainHistoryFor = (
  installCommand: string,
  before: readonly string[] = [],
  after: readonly string[] = []
) =>
  [
    ...before,
    'history_pid=""',
    `if [[ "\${GITHUB_REF:-}" == refs/heads/main ]]; then`,
    `  ${mainHistoryFetch} &`,
    "  history_pid=$!",
    "fi",
    "status=0",
    `${installBun} &&`,
    `  PATH="$RUNNER_TEMP/bun:$PATH" ${installCommand} || status=$?`,
    'if [[ -n "$history_pid" ]]; then',
    '  wait "$history_pid" || status=$?',
    "fi",
    ...after,
    'exit "$status"',
  ].join("\n");
const installDepsWithMainHistory = installDepsWithMainHistoryFor(frozenInstall);
const installRootDepsWithMainHistory =
  installDepsWithMainHistoryFor(frozenRootInstall);
const checkLastGreenToken = `\${{ github.event_name == 'push' && github.ref == 'refs/heads/main' && github.token || '' }}`;
const checkInstallWithPrefetch = installDepsWithMainHistoryFor(
  frozenInstall,
  [
    'lookup_token="$LAST_GREEN_LOOKUP_TOKEN"',
    "unset LAST_GREEN_LOOKUP_TOKEN",
    'lookup_pid=""',
    `if [[ "$GITHUB_EVENT_NAME" == push && "\${GITHUB_REF:-}" == refs/heads/main ]]; then`,
    '  GH_TOKEN="$lookup_token" gh run list --repo "$GITHUB_REPOSITORY" --workflow ci.yaml --branch main --status success --limit 10 --json headSha,event \\',
    '    --jq \'first(.[] | select(.event == "push" or .event == "schedule" or .event == "workflow_dispatch")) | .headSha // empty\' > "$RUNNER_TEMP/last-green-main-sha" &',
    "  lookup_pid=$!",
    "fi",
    "unset lookup_token",
  ],
  [
    'if [[ -n "$lookup_pid" ]]; then',
    '  base=""',
    '  if wait "$lookup_pid" && candidate="$(< "$RUNNER_TEMP/last-green-main-sha")" &&',
    '    [[ "$candidate" =~ ^[a-f0-9]{40}$ ]]; then',
    '    base="$candidate"',
    "  fi",
    '  printf \'CI_PREFETCHED_LAST_GREEN_SHA=%s\\n\' "$base" >> "$GITHUB_ENV"',
    "fi",
  ]
);
const matchesMainHistoryInstall = (run: string | undefined) => {
  const trimmed = run?.trim();
  return (
    trimmed === installDepsWithMainHistory ||
    trimmed === installRootDepsWithMainHistory ||
    trimmed === checkInstallWithPrefetch
  );
};
const installsDependencies = /\b(?:bun install|bun ci|npm ci|npm install)\b/u;
const renovateInstall =
  'npm ci --prefix "$RUNNER_TEMP/renovate-cli" --no-audit --no-fund';
const renovateScope = "steps.scope.outputs.renovate == 'true'";
const changesScopeFlags = ["console", "knowledge_postgres", "photos_runtime"];
const changesScopeCondition = (flag: string) =>
  `needs.changes.outputs.${flag} != 'false'`;
const e2eJob = "e2e";
const e2eCondition = changesScopeFlags.map(changesScopeCondition).join(" || ");
const e2eInstall = `${frozenInstall} \${{ needs.changes.outputs.console == 'false' && needs.changes.outputs.knowledge_postgres == 'false' && '--filter photos' || '' }}`;
const coreJobs = ["check", "tests"];
const checkScopeRun = [
  `${installPinnedTools} &`,
  "tools_pid=$!",
  "bun scripts/ci/ci-gates.ts &",
  "gates_pid=$!",
  "status=0",
  "bun scripts/ci/ci-workspaces.ts scope || status=$?",
  'wait "$tools_pid" || status=$?',
  'wait "$gates_pid" || status=$?',
  addToolsToPath,
  'exit "$status"',
].join("\n");
const fixtureCommands: Readonly<Record<string, readonly string[]>> = {
  "photos-fixtures": [
    "npm test -w apps/photos",
    "node_modules/.bin/effect-tsgo tsc -p deploy/photos/tests --noEmit",
    "node --test deploy/photos/tests/link-policy.test.ts",
    "node_modules/.bin/vitest run --root deploy/photos --exclude **/link-policy.test.ts",
  ],
  "shell-fixtures": [
    skillsBuild,
    "npm --prefix tools/skills run typecheck",
    "npm --prefix tools/skills test",
    "./scripts/run-shell-fixtures.sh",
  ],
  [tsFixturesLane]: [
    "npx effect-tsgo tsc -p deploy/work-t3code/src",
    "npx effect-tsgo tsc -p deploy/t3code-desktop/node-profiles",
    "npx vitest run --root deploy/work-t3code",
    "npx vitest run --root deploy/t3code-desktop/node-profiles",
    "node_modules/.bin/effect-tsgo tsc -p deploy/tsconfig.render-tests.json",
    "node --test deploy/eso/tests/render.test.ts deploy/work-t3code-desktop/tests/render.test.ts",
    "npm --prefix tools/ghcr-retention test",
    "npm --prefix tools/postgres-ops test",
  ],
};

const fixtureCommandProblems = (jobName: string, steps: readonly Step[]) => {
  const problems = [];
  const commands = steps.flatMap((step) => step.run?.split("\n") ?? []);
  const laneInvocation = `node scripts/ci/lanes.ts ${jobName}`;
  if (
    (jobName === tsFixturesLane ||
      jobName === "shell-fixtures" ||
      jobName === "photos-fixtures") &&
    commands.some((line) => {
      const command = line.trim();
      return (
        command === laneInvocation ||
        command === `${laneInvocation} || status=$?` ||
        command === unitFixtureRun(laneInvocation)
      );
    })
  ) {
    commands.push(...fixtureLaneCommands(jobName));
  }
  for (const command of fixtureCommands[jobName] ?? []) {
    if (
      !commands.some(
        (line) =>
          line.trim() === command || line.trim().startsWith(`${command} `)
      )
    ) {
      problems.push(`${jobName} must run ${command}`);
    }
  }
  return problems;
};

const installConditionMatches = (
  steps: readonly Step[],
  index: number,
  job: string
) => {
  const step = steps[index];
  if (
    step === undefined ||
    Object.hasOwn(step, "continue-on-error") ||
    Object.hasOwn(step, "if")
  ) {
    return false;
  }
  if (job !== e2eJob && matchesMainHistoryInstall(step.run)) {
    return true;
  }
  const bun = steps
    .slice(0, Math.max(0, index))
    .find((candidate) => candidate.run === installBun);
  return (
    step.run === (job === e2eJob ? e2eInstall : frozenInstall) &&
    bun !== undefined &&
    !Object.hasOwn(bun, "if") &&
    !Object.hasOwn(bun, "continue-on-error")
  );
};

const installsPinnedTools = (step: Step, condition: string) => {
  const lines = new Set(
    String(step.run)
      .split("\n")
      .map((line) => line.trim())
  );
  return (
    step.if === condition &&
    !Object.hasOwn(step, "continue-on-error") &&
    lines.has(installPinnedTools) &&
    lines.has(addToolsToPath)
  );
};

const verifyDependencies = (
  job: string,
  steps: readonly Step[],
  check: string,
  matchesCheck = (step: Step) => step.run === `./scripts/${check}`,
  runtime: "node" | "bun" = "node"
) => {
  const problems = [];
  const checkIndex = steps.findIndex(matchesCheck);
  const installIndex = steps.findIndex((_, index) =>
    installConditionMatches(steps, index, job)
  );
  const nodeIndex = steps.findIndex(
    (step) => step.uses === setupNode && !Object.hasOwn(step, "if")
  );
  const needsNode = runtime === "node";
  if (
    needsNode &&
    (nodeIndex === -1 || steps[nodeIndex]?.with?.["node-version"] !== 24)
  ) {
    problems.push(`${job} must set up pinned Node 24`);
  }
  if (installIndex === -1 || checkIndex <= installIndex) {
    problems.push(`${job} must install dependencies before ${check}`);
  }
  if (needsNode && (nodeIndex === -1 || nodeIndex >= installIndex)) {
    problems.push(`${job} must set up Node before installing dependencies`);
  }
  if (
    steps.filter((step) =>
      step.run
        ?.split("\n")
        .some(
          (line) =>
            installsDependencies.test(line) &&
            !(job === "check" && line === renovateInstall)
        )
    ).length !== 1
  ) {
    problems.push(`${job} must use one dependency install for its checks`);
  }
  return { checkIndex, installIndex, problems };
};

const scopedFixtureStep = (step: Step | undefined, condition: string) =>
  step?.if === condition && !Object.hasOwn(step, "continue-on-error");

const renovateValidator =
  '"$RUNNER_TEMP/renovate-cli/node_modules/.bin/renovate-config-validator" --strict';
const renovateProblem =
  "check must run scoped Renovate validation and dry run after setup";
const cachesRenovateCli = (step: Step) =>
  step.id === "renovate-cli-cache" &&
  scopedFixtureStep(step, renovateScope) &&
  step.uses?.startsWith("actions/cache@") &&
  step.with?.path === `\${{ runner.temp }}/renovate-cli` &&
  String(step.with?.key).includes(
    `\${{ steps.setup-node.outputs.node-version }}-\${{ env.RENOVATE_VERSION }}-\${{ hashFiles('.github/renovate-cli/package-lock.json') }}`
  );
const installsRenovateCli = (step: Step) =>
  scopedFixtureStep(
    step,
    `${renovateScope} && steps.renovate-cli-cache.outputs.cache-hit != 'true'`
  ) && step.run?.split("\n").includes(renovateInstall);

const renovateStepProblems = (steps: readonly Step[]) => {
  const required = [
    (step: Step) => step.uses === setupNode && step.id === "setup-node",
    (step: Step) => step.id === "scope",
    (step: Step) =>
      step.name === "Read Renovate version" &&
      scopedFixtureStep(step, renovateScope) &&
      step.run?.includes(".github/renovate-cli/package.json"),
    cachesRenovateCli,
    installsRenovateCli,
    (step: Step) =>
      step.run === renovateValidator && scopedFixtureStep(step, renovateScope),
    (step: Step) =>
      step.name === "Dry run" &&
      scopedFixtureStep(step, renovateScope) &&
      step.run?.includes("--platform=local --dry-run=lookup"),
  ];
  const indexes = required.map((match) => steps.findIndex(match));
  return indexes.every((index, i) => index > (indexes[i - 1] ?? -1))
    ? []
    : [renovateProblem];
};

const checkStepName = "Lint, format, typecheck, and verify";
const checkRunProblem =
  "check must run lint, format, typecheck, and validation in parallel, run TS-slop and Knip in parallel after Oxlint, and fail on any error";
const checkScopeOrderProblem =
  "check must install pinned tools after bun install and before verify.sh";
const checkCacheProblem =
  "check must restore scoped TypeScript build info before typecheck and save it afterward on main";
const checkHistoryProblem = "check must fetch full history for verify.sh";
const checkEnv = {
  CI_SHELL_FIXTURES: `\${{ steps.scope.outputs.shell_fixtures }}`,
  CI_WORKSPACES: workspaceOutput,
  VERIFY_DEPLOYER: `\${{ steps.scope.outputs.deployer }}`,
  VERIFY_HISTORY_SCAN: "true",
  VERIFY_KUSTOMIZE: `\${{ steps.scope.outputs.verify_kustomize }}`,
  VERIFY_PERSONAL_SKILLS: `\${{ steps.scope.outputs.verify_personal_skills }}`,
  VERIFY_TS_SLOP: "false",
};
const knipCommand =
  "./node_modules/.bin/knip --workspace apps/console --workspace packages/api --workspace packages/design --workspace packages/domain --workspace packages/k8s --workspace packages/victoriametrics --workspace packages/fixtures";
const checkRun = [
  "run_lint() {",
  '  ./node_modules/.bin/oxlint . || return "$?"',
  "  node scripts/ci/ts-slop.ts &",
  "  slop_pid=$!",
  `  ${knipCommand} &`,
  "  knip_pid=$!",
  "  lint_status=0",
  '  wait "$slop_pid" || lint_status=$?',
  '  wait "$knip_pid" || lint_status=$?',
  '  return "$lint_status"',
  "}",
  "run_typecheck() {",
  `  if [[ "$CI_WORKSPACES" != '[]' ]]; then`,
  "    # Restored outputs may be newer than this checkout; still compare input contents.",
  "    find apps packages -name node_modules -prune -o -name tsconfig.tsbuildinfo -exec touch -t 200001010000 {} + &&",
  "      node scripts/ci/ci-workspaces.ts typecheck",
  "  fi",
  "}",
  "run_validation() {",
  '  ./scripts/verify.sh || return "$?"',
  '  if [[ "$CI_SHELL_FIXTURES" != false ]]; then',
  `    ${skillsBuild} &&`,
  `      ${shellFixtureStep}`,
  "  fi",
  "}",
  "pids=()",
  'run_lint & pids+=("$!")',
  'npx oxfmt --check . & pids+=("$!")',
  'run_typecheck & pids+=("$!")',
  'run_validation & pids+=("$!")',
  "status=0",
  `for pid in "\${pids[@]}"; do`,
  '  wait "$pid" || status=$?',
  "done",
  'exit "$status"',
].join("\n");

const typecheckCacheProblems = (steps: readonly Step[], checkIndex: number) => {
  const restore = steps.findIndex((step) => step.id === "tsbuildinfo");
  const save = steps.findIndex(
    (step) => step.name === "Save TypeScript build info"
  );
  const restores = steps[restore];
  const saves = steps[save];
  const saveScope = `github.ref == 'refs/heads/main' && ${workspaceScope} && steps.tsbuildinfo.outputs.cache-hit != 'true'`;
  return restore !== -1 &&
    restore < checkIndex &&
    checkIndex < save &&
    scopedFixtureStep(restores, workspaceScope) &&
    scopedFixtureStep(saves, saveScope) &&
    restores?.uses?.startsWith("actions/cache/restore@") &&
    saves?.uses?.startsWith("actions/cache/save@") &&
    typeof restores?.with?.path === "string" &&
    restores.with.path === saves.with?.path &&
    saves.with?.key === `\${{ steps.tsbuildinfo.outputs.cache-primary-key }}`
    ? []
    : [checkCacheProblem];
};

const checkProblems = (job: Job | undefined) => {
  const steps = job?.steps ?? [];
  const { checkIndex, installIndex, problems } = verifyDependencies(
    "check",
    steps,
    "verify.sh",
    (step) => step.name === checkStepName
  );
  const check = steps[checkIndex];
  if (check === undefined) {
    problems.push(`missing required step: ${checkStepName}`);
  } else if (
    check.run?.trim() !== checkRun ||
    Object.hasOwn(check, "if") ||
    Object.hasOwn(check, "continue-on-error") ||
    Object.hasOwn(job ?? {}, "continue-on-error")
  ) {
    problems.push(checkRunProblem);
  }
  for (const [name, value] of Object.entries(checkEnv)) {
    if (check?.env?.[name] !== value) {
      problems.push(`check must pass ${name} to the combined checks`);
    }
  }
  const scope = steps.findIndex((step) => step.id === "scope");
  if (scope <= installIndex || scope >= checkIndex) {
    problems.push(checkScopeOrderProblem);
  }
  return [
    ...problems,
    ...typecheckCacheProblems(steps, checkIndex),
    ...fixtureCommandProblems("shell-fixtures", steps),
  ];
};

const postgresStartName =
  "Start Postgres with pgvector and pg_textsearch in the background";
const photosPrefetchName = "Prefetch pinned Photos images";
const postgresScope = changesScopeCondition("knowledge_postgres");
const photosRuntimeScope = changesScopeCondition("photos_runtime");
const consoleScope = changesScopeCondition("console");
const consoleSetupName = "Install Chromium and build Console web assets";
const galleryName = "Console Gallery keyboard and axe";
const galleryRun =
  "npx playwright test --config apps/console/e2e/overview/playwright.config.ts apps/console/e2e/overview/data-primitives.spec.ts apps/console/e2e/overview/primitives-a11y.spec.ts";
const postgresReadyName = "Wait for Postgres readiness";
const knowledgePostgresName = "Run Knowledge suites against Postgres";
const knowledgePostgresRun = "npm run test:pg -w apps/knowledge";
const photosRuntimeName = "Exercise Photos sharing in disposable containers";
const e2eRuntimeSteps = [
  [postgresReadyName, "node scripts/ci/knowledge-pg.ts", postgresScope],
  [knowledgePostgresName, knowledgePostgresRun, postgresScope],
  [
    photosRuntimeName,
    "node deploy/photos/tests/runtime.ts",
    photosRuntimeScope,
  ],
] as const;
const consolePerfName = "Console budgets and production smoke";
const trainingBrowserRun =
  "npx playwright test --config apps/console/e2e/overview/playwright.config.ts apps/console/e2e/overview/training.spec.ts";
const trainingOutcome = "aggregate outcomes show a matched window";
const e2eTrainingSteps = [
  {
    name: "Prepare disposable Training databases",
    run: [
      "for ((attempt = 0; attempt < 120; attempt += 1)); do",
      '  if [[ -s "$RUNNER_TEMP/console-training-pg.status" ]]; then',
      "    break",
      "  fi",
      "  sleep 1",
      "done",
      'cat "$RUNNER_TEMP/console-training-pg.log"',
      'test "$(cat "$RUNNER_TEMP/console-training-pg.status")" = 0',
      "bash apps/console/tests/support/training-postgres.sh prepare",
    ].join("\n"),
  },
  {
    env: {
      CONSOLE_TRAINING_TEST_DATABASE_URL:
        "postgresql://postgres@127.0.0.1:55432/training_integration",
    },
    name: "Training production integration",
    run: "npm --prefix apps/console test -- tests/training-live.test.ts",
  },
  {
    env: { CONSOLE_TRAINING_ENABLED: "false", CONSOLE_WEB_BUILT: "1" },
    name: "Training browser fixtures",
    run: `${trainingBrowserRun} --grep-invert '${trainingOutcome}'`,
  },
  {
    env: {
      CONSOLE_TRAINING_DATABASE_URL:
        "postgresql://postgres@127.0.0.1:55432/training_browser",
      CONSOLE_TRAINING_ENABLED: "true",
      CONSOLE_WEB_BUILT: "1",
    },
    name: "Training browser against seeded Postgres",
    run: [
      "node apps/console/tests/support/seed-training.ts",
      `${trainingBrowserRun} --grep '${trainingOutcome}' --output "$RUNNER_TEMP/console-training-results"`,
    ].join("\n"),
  },
  {
    action: /^actions\/upload-artifact@[0-9a-f]{40}$/u,
    name: "Upload synthetic Training screenshots",
    with: {
      "if-no-files-found": "error",
      name: "console-training-screenshots",
      path: `\${{ runner.temp }}/console-training-results/**/training-*.png`,
    },
  },
] as const;
const chromiumInstall = "npx playwright install --only-shell chromium";
const consoleSetupRun = [
  `${chromiumInstall} &`,
  "chromium_pid=$!",
  "(cd apps/console && npx vite build) &",
  "build_pid=$!",
  "status=0",
  'wait "$chromium_pid" || status=$?',
  'wait "$build_pid" || status=$?',
  'exit "$status"',
].join("\n");
const requiredE2eStep = (
  step: Step | undefined,
  command: string,
  scope: string,
  directory?: string
) =>
  step?.run?.trim() === command &&
  step["working-directory"] === directory &&
  step.if === scope &&
  !Object.hasOwn(step, "continue-on-error");

const e2ePrefetchProblems = (steps: readonly Step[]) => {
  const node = steps.findIndex((step) => step.uses === setupNode);
  return (
    [
      [
        postgresStartName,
        postgresScope,
        [
          "docker build -t knowledge-pg",
          "docker run -d --name knowledge-pg",
          "knowledge-pg.status",
          "2>&1 &",
        ],
      ],
      [
        photosPrefetchName,
        photosRuntimeScope,
        ["docker pull -q", "PHOTOS_PREFETCH_DIR", "<<'PREFETCH' &"],
      ],
    ] as const
  ).flatMap(([name, scope, markers]) => {
    const index = steps.findIndex((step) => step.name === name);
    const step = steps[index];
    return index > 0 &&
      index < node &&
      step?.if === scope &&
      markers.every((marker) => step.run?.includes(marker))
      ? []
      : [`e2e must run scoped ${name} in the background before Node setup`];
  });
};

const e2eTrainingProblems = (steps: readonly Step[]): readonly string[] =>
  e2eTrainingSteps.flatMap((training, index) => {
    const step = steps[index];
    const { uses, run, ...actual } = step ?? {};
    const { action, ...expected } = { action: undefined, ...training };
    const actionMatches = action ? action.test(uses ?? "") : uses === undefined;
    return actionMatches &&
      isDeepStrictEqual(
        run === undefined ? actual : { ...actual, run: run.trim() },
        { ...expected, if: consoleScope }
      )
      ? []
      : [
          `${expected.name} must run in order after Gallery and before Console perf with its Training configuration`,
        ];
  });

const e2eRuntimeProblems = (runtime: readonly Step[]) => {
  const problems = e2eRuntimeSteps.flatMap(([name, command, scope], index) => {
    const step = runtime[index];
    return step?.name === name && requiredE2eStep(step, command, scope)
      ? []
      : [`${name} must run in order after Console perf with its suite scope`];
  });
  if (
    runtime[1]?.env?.DATABASE_URL !==
    "postgresql://postgres:knowledge@localhost:5432/knowledge"
  ) {
    problems.push(`${knowledgePostgresName} must use the live Postgres URL`);
  }
  if (
    runtime.length !== e2eRuntimeSteps.length ||
    runtime[2]?.["timeout-minutes"] !== 12
  ) {
    problems.push(`${photosRuntimeName} must end e2e with a 12-minute timeout`);
  }
  return problems;
};

const consolePerfStepMatches = (step: Step | undefined) =>
  requiredE2eStep(step, "npm run perf", consoleScope, "apps/console") &&
  !Object.hasOwn(step?.env ?? {}, "VITE_CONSOLE_GALLERY");

const e2eSuiteProblems = (workflow: Workflow) => {
  const browserSteps = workflow.jobs?.[e2eJob]?.steps ?? [];
  const check = workflow.jobs?.check?.steps ?? [];
  const { checkIndex, problems } = verifyDependencies(
    e2eJob,
    browserSteps,
    consoleSetupName,
    (step) => step.name === consoleSetupName
  );
  const setup = browserSteps[checkIndex];
  if (
    !requiredE2eStep(setup, consoleSetupRun, consoleScope) ||
    setup?.env?.VITE_CONSOLE_GALLERY !== "true" ||
    browserSteps.filter((step) => step.run?.includes(chromiumInstall))
      .length !== 1
  ) {
    problems.push(
      "e2e must install headless Chromium once and wait for it and the web build"
    );
  }
  const afterSetup = browserSteps.slice(checkIndex + 1);
  const galleryIndex = afterSetup.findIndex(
    (step) => step.name === galleryName
  );
  const gallery = afterSetup[galleryIndex];
  if (
    !requiredE2eStep(gallery, galleryRun, consoleScope) ||
    gallery?.env?.CONSOLE_WEB_BUILT !== "1" ||
    check.some((step) => step.name === galleryName)
  ) {
    problems.push(
      `${galleryName} must run after scoped Chromium installation and reuse the web build in e2e, not check`
    );
  }
  const perfIndex = afterSetup.findIndex(
    (step) => step.name === consolePerfName
  );
  if (
    perfIndex !== galleryIndex + 1 + e2eTrainingSteps.length ||
    !consolePerfStepMatches(afterSetup[perfIndex]) ||
    check.some((step) => step.name === consolePerfName)
  ) {
    problems.push(
      "Console production gate must run with a gallery-free build after Training in e2e, not check"
    );
  }
  return [
    ...problems,
    ...e2ePrefetchProblems(browserSteps),
    ...e2eTrainingProblems(afterSetup.slice(galleryIndex + 1, perfIndex)),
    ...e2eRuntimeProblems(afterSetup.slice(perfIndex + 1)),
  ];
};

const kindJobs = [
  "console-runtime-e2e",
  "console-e2e",
  "manifest-smoke",
  "bootstrap-iac",
  "apps-iac",
];

const dependencyList = (needs: Job["needs"]): readonly string[] =>
  typeof needs === "string" ? [needs] : (needs ?? []);

const renovateProblems = ({ jobs = {} }: Workflow) => [
  ...renovateStepProblems(jobs.check?.steps ?? []),
  ...(jobs.renovate ||
  Object.hasOwn(jobs.changes?.outputs ?? {}, "renovate") ||
  dependencyList(jobs.ci?.needs).includes("renovate")
    ? ["Renovate must not be a standalone CI job"]
    : []),
];

const checkoutStep = (job: Job | undefined) =>
  job?.steps?.find((step) => String(step.uses).startsWith("actions/checkout@"));

const runtimeGateProblems = (workflow: Workflow) => {
  const changes = workflow.jobs?.changes;
  const scopeCommand = "node scripts/ci/ci-workspaces.ts e2e-scope";
  const scopeSteps = changes?.steps ?? [];
  const { checkIndex, problems } = verifyDependencies(
    "changes",
    scopeSteps,
    scopeCommand,
    (step) => step.id === "diff" && step.run === scopeCommand
  );
  if (
    checkoutStep(changes)?.with?.["fetch-depth"] !== 0 ||
    scopeSteps[checkIndex]?.if !== undefined
  ) {
    problems.push(
      "E2E changes must compare against full history unconditionally"
    );
  }
  const dependencies = dependencyList(workflow.jobs?.e2e?.needs);
  for (const job of ["changes", ...kindJobs]) {
    if (!dependencies.includes(job)) {
      problems.push(`the main e2e check must depend on ${job}`);
    }
  }
  if (workflow.jobs?.["console-runtime-e2e"]) {
    const smoke = workflow.jobs["console-runtime-e2e"]?.steps?.find(
      (step) => step.run === "node apps/console/e2e/runtime/main.ts"
    );
    if (smoke?.env?.CONSOLE_E2E_DISPOSABLE !== "1") {
      problems.push(
        "Console runtime smoke must opt in to its disposable Kind cluster"
      );
    }
  } else {
    problems.push("missing Console runtime e2e job");
  }
  return problems;
};

const kindSeparationProblems = ({ jobs = {} }: Workflow) =>
  kindJobs
    .filter((job) => jobs[job] || dependencyList(jobs.ci?.needs).includes(job))
    .map((job) => `${job} must stay outside the required ci workflow`);

const unitTestCommand = "node scripts/ci/ci-workspaces.ts test";
const knowledgeEvalCommands = [
  "npm run eval -w apps/knowledge -- --json --subset",
  "npm run eval:style -w apps/knowledge",
];
const unitStepName = "Unit tests (including Console)";
const unitStepProblem = `${unitStepName} must run scoped tests and fixtures, always run Knowledge evals, and fail on error`;
const unitToolsProblem =
  "tests must install pinned tools before Photos and TypeScript fixtures";
const classifierDependenciesProblem =
  "tests must install classifier proxy dependencies before full and classifier-scoped runs";
const classifierWorkspaceScope = `contains(steps.scope.outputs.workspaces, '"deploy/email-classifier"')`;
const classifierScope = `${fullSuiteScope} || ${classifierWorkspaceScope}`;
const classifierInstallRun = [
  'python3 -m venv "$RUNNER_TEMP/classifier-test"',
  '"$RUNNER_TEMP/classifier-test/bin/python3" -m pip install -r deploy/email-classifier/requirements-test.txt',
  'echo "$RUNNER_TEMP/classifier-test/bin" >> "$GITHUB_PATH"',
].join("\n");
const installsClassifierDependencies = (step: Step) =>
  scopedFixtureStep(step, classifierScope) &&
  step.run?.trim() === classifierInstallRun;
const rootTestSuccessCondition =
  'if [[ "$CI_WORKSPACES" == all && "$status" == 0 ]]; then';
const scopedUnitRun = [
  "pids=()",
  ...knowledgeEvalCommands.map((command) => `${command} & pids+=("$!")`),
  "status=0",
  `${unitTestCommand} || status=$?`,
  "root_tests_passed=0",
  "passed_workspaces=",
  rootTestSuccessCondition,
  "  root_tests_passed=1",
  'elif [[ "$status" == 0 ]]; then',
  '  passed_workspaces="$CI_WORKSPACES"',
  "fi",
  "# Workspace tests and Photos fixtures can build into the same directory.",
  'if [[ "$CI_PHOTOS" != false ]]; then',
  `  ${unitFixtureRun(photosFixtureStep)}`,
  "fi",
  'if [[ "$CI_TYPESCRIPT_FIXTURES" != false ]]; then',
  `  ${unitFixtureRun(tsFixtureRun)}`,
  "fi",
  `for pid in "\${pids[@]}"; do`,
  '  wait "$pid" || status=$?',
  "done",
  'exit "$status"',
].join("\n");
const scopedUnitEnvironment = {
  CI_FIXTURE_SUITES: `\${{ steps.scope.outputs.fixture_suites }}`,
  CI_PHOTOS: photosOutput,
  CI_TYPESCRIPT_FIXTURES: `\${{ steps.scope.outputs.typescript_fixtures }}`,
  CI_WORKSPACES: workspaceOutput,
};
const scopedUnitStepMatches = (step: Step | undefined) =>
  step?.run?.trim() === scopedUnitRun &&
  !Object.hasOwn(step, "if") &&
  !Object.hasOwn(step, "continue-on-error") &&
  Object.entries(scopedUnitEnvironment).every(
    ([name, value]) => step.env?.[name] === value
  );

const scopedUnitProblems = (unitJob: Job | undefined) => {
  const steps = unitJob?.steps ?? [];
  const {
    checkIndex: unitIndex,
    installIndex,
    problems,
  } = verifyDependencies(
    "tests",
    steps,
    unitStepName,
    (step) => step.name === unitStepName
  );
  if (
    !scopedUnitStepMatches(steps[unitIndex]) ||
    Object.hasOwn(unitJob ?? {}, "continue-on-error")
  ) {
    problems.push(unitStepProblem);
  }
  const scopeIndex = steps.findIndex((step) => step.id === "scope");
  const scopedSetup =
    scopeIndex === -1
      ? []
      : steps.slice(
          Math.max(installIndex, scopeIndex) + 1,
          Math.max(0, unitIndex)
        );
  if (
    !scopedSetup.some((step) => installsPinnedTools(step, fixtureToolsScope))
  ) {
    problems.push(unitToolsProblem);
  }
  if (!scopedSetup.some(installsClassifierDependencies)) {
    problems.push(classifierDependenciesProblem);
  }
  return [
    ...problems,
    ...tsFixtureCommandProblems(tsFixtureCommands),
    ...fixtureCommandProblems(tsFixturesLane, steps),
    ...fixtureCommandProblems("photos-fixtures", steps),
  ];
};

const imagesSelected = "needs.changes.outputs.images != '[]'";
const buildOnly =
  "github.event_name == 'pull_request' || github.ref != 'refs/heads/main'";
const stageSettled =
  "(needs.stage.result == 'success' || needs.stage.result == 'failure')";
const ciImageCondition = `${imagesSelected} && (${buildOnly})`;
const resultTest = (name: string) => {
  const test = `test "\${{ needs.${name}.result }}"`;
  return name === e2eJob
    ? `${test} = success || ${test} = skipped`
    : `${test} = success`;
};
const aggregateStep = (jobs: Jobs) =>
  jobs.ci?.steps?.find(
    (step) => step.name === "Require Console and repository checks"
  );
const aggregateGuard = `test "\${{ contains(needs.*.result, 'failure') || contains(needs.*.result, 'cancelled') }}" = false`;
const strictlyRequiredJobs = ["changes", ...coreJobs];
const requiredJobs = [...strictlyRequiredJobs, e2eJob];
const ciJobs = [...requiredJobs, "image", "ci"];
const ciJobListProblems = (jobs: Jobs) =>
  Object.keys(jobs).length === ciJobs.length &&
  ciJobs.every((name) => Object.hasOwn(jobs, name))
    ? []
    : ["ci.yaml must have exactly changes, check, tests, e2e, image, and ci"];
const independentJobProblems = (jobs: Jobs) => {
  const problems = [];
  for (const name of strictlyRequiredJobs) {
    const job = jobs[name];
    if (!job || Object.hasOwn(job, "needs") || Object.hasOwn(job, "if")) {
      problems.push(`${name} must start independently`);
    }
  }
  return problems;
};
const aggregateProblems = (
  jobs: Jobs,
  aggregate: Step | undefined,
  aggregateTests: readonly string[]
) =>
  jobs.ci?.if !== "always() && github.event_name == 'pull_request'" ||
  !aggregateTests.includes(aggregateGuard) ||
  Object.hasOwn(aggregate ?? {}, "if") ||
  Object.hasOwn(aggregate ?? {}, "continue-on-error") ||
  Object.hasOwn(jobs.ci ?? {}, "continue-on-error")
    ? ["ci must run only for PRs and reject failed or cancelled dependencies"]
    : [];

const gateProblems = ({ jobs = {} }: Workflow) => {
  const aggregate = aggregateStep(jobs);
  const aggregateTests = String(aggregate?.run).trim().split(/\n\s*/u);
  const problems = [
    ...ciJobListProblems(jobs),
    ...independentJobProblems(jobs),
    ...aggregateProblems(jobs, aggregate, aggregateTests),
  ];
  const dependencies = dependencyList(jobs.ci?.needs);
  for (const name of [...requiredJobs, "image"]) {
    if (!dependencies.includes(name)) {
      problems.push(`ci must depend on ${name}`);
    }
  }
  for (const name of requiredJobs) {
    if (!aggregateTests.includes(resultTest(name))) {
      const skip = name === e2eJob ? " or be skipped" : "";
      problems.push(`ci must require ${name} to succeed${skip}`);
    }
  }
  if (["stage", "publish"].some((name) => Object.hasOwn(jobs, name))) {
    problems.push("ci must not allocate a runner for image release");
  }
  return problems;
};

const publishCommand = "bun scripts/ci/publish.ts";
const releaseCommand =
  /cosign\s+(?:sign|attest)\b|imagetools\s+create\b|scripts\/ci\/publish\.ts\b/u;

const releaseOutsidePublishProblems = (jobs: Jobs) => {
  const problems = [];
  for (const [name, job] of Object.entries(jobs)) {
    if (name === "publish") {
      continue;
    }
    if (job.permissions?.["id-token"] === "write") {
      problems.push(`${name} must not hold a signing identity`);
    }
    if (
      (job.steps ?? []).some((step) => releaseCommand.test(String(step.run)))
    ) {
      problems.push(`${name} must not sign, attest or tag images`);
    }
  }
  return problems;
};

const publishReleaseProblems = (publish: Job | undefined) => {
  const steps = (publish?.steps ?? []).filter((step) =>
    releaseCommand.test(String(step.run))
  );
  const [release] = steps;
  if (
    publish?.permissions?.["id-token"] !== "write" ||
    steps.length !== 1 ||
    release?.run !== publishCommand ||
    Object.hasOwn(release, "if") ||
    Object.hasOwn(release, "continue-on-error") ||
    release.env?.IMAGES_JSON !== `\${{ needs.changes.outputs.images }}` ||
    release.env?.RELEASE_SHA !== `\${{ github.event.workflow_run.head_sha }}` ||
    release.env?.GH_TOKEN !== `\${{ github.token }}`
  ) {
    return [
      "publish must run the staged image release script with the signing identity",
    ];
  }
  return [];
};

const actionSteps = (steps: readonly Step[], action: string) =>
  steps.filter((step) => step.uses?.startsWith(`${action}@`));

const imageJobProblems = (image: Job | undefined, name: "image" | "stage") => {
  const staging = name === "stage";
  const matrix = image?.strategy?.matrix;
  return Array.isArray(image?.needs) &&
    String(image.needs) === "changes" &&
    image.if === (staging ? imagesSelected : ciImageCondition) &&
    image.name === `${name} \${{ matrix.image.name }}` &&
    image.strategy?.["fail-fast"] === false &&
    matrix?.image === `\${{ fromJSON(needs.changes.outputs.images) }}` &&
    image.permissions?.contents === "read" &&
    (staging
      ? image.permissions.packages === "write"
      : !Object.hasOwn(image.permissions, "packages")) &&
    !Object.hasOwn(image, "continue-on-error")
    ? []
    : [`${name} must run the scoped matrix after changes`];
};

const imageCacheRef = `type=registry,ref=\${{ env.IMAGE }}:buildcache`;
const imageDockerfile = `\${{ matrix.image.dir }}/Dockerfile`;
const digestOutput = `type=image,name=\${{ env.IMAGE }},push-by-digest=true,name-canonical=true,push=true,compression=gzip,compression-level=1`;

const imageBuildProblems = (steps: readonly Step[]) => {
  const [build, ...others] = actionSteps(steps, "docker/build-push-action");
  return others.length === 0 &&
    build?.with?.context === "." &&
    build.with.file === imageDockerfile &&
    build.with["cache-from"] === imageCacheRef &&
    Object.keys(build.with).length === 3 &&
    !Object.hasOwn(build, "if") &&
    !Object.hasOwn(build, "continue-on-error") &&
    [
      "docker/login-action",
      "docker/metadata-action",
      "actions/upload-artifact",
    ].every((action) => actionSteps(steps, action).length === 0)
    ? []
    : ["image must build without push or cache export on PR and non-main runs"];
};

const stageStep = (step: Step | undefined) =>
  step !== undefined &&
  !Object.hasOwn(step, "if") &&
  !Object.hasOwn(step, "continue-on-error");

const stageBuildProblems = (steps: readonly Step[]) => {
  const [push, ...others] = actionSteps(steps, "docker/build-push-action");
  const inputs = push?.with;
  return stageStep(push) &&
    others.length === 0 &&
    push?.id === "push" &&
    inputs?.context === "." &&
    String(inputs.outputs).trim() === digestOutput &&
    !Object.hasOwn(inputs, "tags") &&
    !Object.hasOwn(inputs, "push") &&
    inputs.file === imageDockerfile &&
    inputs["cache-from"] === imageCacheRef &&
    String(inputs["cache-to"]).startsWith(`${imageCacheRef},`)
    ? []
    : [
        "stage must push by digest without a tag and export build cache only on main",
      ];
};

const imageRegistryProblems = (steps: readonly Step[]) => {
  const [login, ...otherLogins] = actionSteps(steps, "docker/login-action");
  const [metadata, ...otherMetadata] = actionSteps(
    steps,
    "docker/metadata-action"
  );
  const push = steps.findIndex((step) => step.id === "push");
  return stageStep(login) &&
    stageStep(metadata) &&
    otherLogins.length === 0 &&
    otherMetadata.length === 0 &&
    login?.with?.registry === "ghcr.io" &&
    metadata?.id === "meta" &&
    steps.indexOf(login) < push &&
    steps.indexOf(metadata) < push
    ? []
    : ["stage must log in and generate metadata before the digest push"];
};

const imageArtifactProblems = (steps: readonly Step[]) => {
  const record = steps.findIndex((step) => step.id === "record");
  const push = steps.findIndex((step) => step.id === "push");
  const [upload, ...otherUploads] = actionSteps(
    steps,
    "actions/upload-artifact"
  );
  return push !== -1 &&
    record > push &&
    stageStep(steps[record]) &&
    steps[record]?.env?.DIGEST === `\${{ steps.push.outputs.digest }}` &&
    stageStep(upload) &&
    upload?.with?.name === `\${{ steps.record.outputs.artifact }}` &&
    upload.with.path === `\${{ runner.temp }}/digest` &&
    upload.with["if-no-files-found"] === "error" &&
    steps.indexOf(upload) > record &&
    otherUploads.length === 0
    ? []
    : ["stage must record and upload a digest artifact after the digest push"];
};

const releaseEventCondition =
  "github.event.workflow_run.head_branch == 'main' && github.event.workflow_run.head_repository.full_name == github.repository && github.event.workflow_run.conclusion == 'success' && contains(fromJSON('[\"push\",\"workflow_dispatch\",\"schedule\"]'), github.event.workflow_run.event)";
const releaseConcurrency = {
  group: `\${{ ${releaseEventCondition} && 'release-main' || format('release-ignored-{0}', github.run_id) }}`,
  queue: "max",
};
const releaseTriggerProblems = (workflow: Workflow) => {
  const problems = [];
  if (
    !isDeepStrictEqual(workflow.on, {
      workflow_run: {
        branches: ["main"],
        types: ["completed"],
        workflows: ["ci"],
      },
    }) ||
    workflow["run-name"] !==
      `\${{ ${releaseEventCondition} && format('release {0}', github.event.workflow_run.head_sha) || 'ignored CI run' }}`
  ) {
    problems.push("release must record the validated main CI commit");
  }
  if (workflow.jobs?.changes?.if !== releaseEventCondition) {
    problems.push("release scope must run only after successful main CI");
  }
  if (!isDeepStrictEqual(workflow.concurrency, releaseConcurrency)) {
    problems.push(
      "release must queue eligible main CI without interference from ignored runs"
    );
  }
  return problems;
};
const releaseStageRunner = `\${{ vars.HOMELAB_RUNNERS == 'true' && github.event.workflow_run.event == 'push' && github.event.workflow_run.head_branch == 'main' && github.event.workflow_run.head_repository.full_name == github.repository && 'homelab-runner' || 'ubuntu-latest' }}`;
const releaseCheckoutProblems = (jobs: Jobs) =>
  ["changes", "stage", "publish", "bind"].flatMap((job) =>
    checkoutStep(jobs[job])?.with?.ref ===
    `\${{ github.event.workflow_run.head_sha }}`
      ? []
      : [`release ${job} must check out the validated commit`]
  );
const releasePublishGateProblems = (jobs: Jobs) =>
  String(jobs.publish?.needs) === "changes,stage" &&
  jobs.publish?.if ===
    `always() && !cancelled() && needs.changes.result == 'success' && ${imagesSelected} && ${stageSettled}` &&
  !Object.hasOwn(jobs.publish, "continue-on-error")
    ? []
    : ["publish must wait for stage"];

const bindReleaseProblems = ({ bind }: Jobs) => {
  const steps = bind?.steps ?? [];
  const commands = steps.filter(({ run }) =>
    run?.includes("release-digests.ts")
  );
  const [command] = commands;
  return String(bind?.needs) === "changes,stage,publish" &&
    bind?.if ===
      "always() && !cancelled() && needs.changes.result == 'success' && (needs.publish.result == 'success' || (needs.changes.outputs.images == '[]' && needs.stage.result == 'skipped' && needs.publish.result == 'skipped'))" &&
    !Object.hasOwn(bind, "continue-on-error") &&
    commands.length === 1 &&
    command?.run === "node scripts/ci/release-digests.ts" &&
    !Object.hasOwn(command, "if") &&
    !Object.hasOwn(command, "continue-on-error") &&
    isDeepStrictEqual(command.env, {
      ALL_IMAGES_JSON: `\${{ needs.changes.outputs.all_images }}`,
      GH_TOKEN: `\${{ github.token }}`,
      IMAGES_JSON: `\${{ needs.changes.outputs.images }}`,
      RELEASE_BASE: `\${{ needs.changes.outputs.release_base }}`,
      RELEASE_BASE_RECORD: `\${{ needs.changes.outputs.release_base_record }}`,
      RELEASE_SHA: `\${{ github.event.workflow_run.head_sha }}`,
    })
    ? []
    : [
        "bind must record exact image digests only after publication or a no-image release",
      ];
};

const stagedImageProblems = (workflow: Workflow) => {
  const { jobs = {} } = workflow;
  const steps = jobs.stage?.steps ?? [];
  return [
    ...releaseTriggerProblems(workflow),
    ...releaseCheckoutProblems(jobs),
    ...imageJobProblems(jobs.stage, "stage"),
    ...stageBuildProblems(steps),
    ...imageRegistryProblems(steps),
    ...imageArtifactProblems(steps),
    ...releaseOutsidePublishProblems(jobs),
    ...releasePublishGateProblems(jobs),
    ...bindReleaseProblems(jobs),
    ...publishReleaseProblems(jobs.publish),
    ...(jobs.stage?.["runs-on"] === releaseStageRunner
      ? []
      : ["stage must opt in only for trusted main pushes"]),
    ...(jobs.publish?.["runs-on"] === "ubuntu-latest"
      ? []
      : ["publish must sign on a GitHub-hosted runner"]),
  ];
};

const imageProblems = ({ jobs = {} }: Workflow) => [
  ...imageJobProblems(jobs.image, "image"),
  ...imageBuildProblems(jobs.image?.steps ?? []),
  ...releaseOutsidePublishProblems(jobs),
];

const historyProblems = {
  changes: "changes must fetch history for the scope comparison",
  check: checkHistoryProblem,
  tests: "tests must fetch history for the main scope comparison",
} as const;

const historyCheckoutMatches = (
  job: Job | undefined,
  jobName: keyof typeof historyProblems
) => {
  const steps = job?.steps ?? [];
  const [checkout] = steps;
  const scopeIndex = steps.findIndex((step) => step.id === "scope");
  const fetchIndex = steps.findIndex((step) =>
    jobName === "check"
      ? !Object.hasOwn(step, "if") &&
        step.run?.trim() === checkInstallWithPrefetch &&
        step.env?.LAST_GREEN_LOOKUP_TOKEN === checkLastGreenToken
      : (step.if === mainHistoryCondition && step.run === mainHistoryFetch) ||
        (!Object.hasOwn(step, "if") && matchesMainHistoryInstall(step.run))
  );
  const fetch = fetchIndex === -1 ? undefined : steps[fetchIndex];
  const mainDepth = `${mainHistoryCondition} && 1 || 0`;
  const depth =
    jobName === "tests"
      ? `\${{ github.event_name == 'pull_request' && 2 || (${mainDepth}) }}`
      : `\${{ ${mainDepth} }}`;
  return (
    checkout !== undefined &&
    checkout === checkoutStep(job) &&
    checkout.with?.["fetch-depth"] === depth &&
    checkout.with?.["persist-credentials"] === false &&
    checkout.with?.ref === undefined &&
    checkout.if === undefined &&
    checkout["continue-on-error"] === undefined &&
    fetch !== undefined &&
    fetch["continue-on-error"] === undefined &&
    (scopeIndex === -1 || fetchIndex < scopeIndex)
  );
};

const scopeEnvMatches = (step: Step, jobName: keyof typeof historyProblems) =>
  step.env?.GH_TOKEN ===
    (jobName === "check" ? undefined : `\${{ github.token }}`) &&
  step.env?.PR_BASE === `\${{ github.event.pull_request.base.sha }}`;

const scopeSelectionProblems = (workflow: Workflow) => {
  const problems = [];
  for (const jobName of ["changes", "check", "tests"] as const) {
    const job = workflow.jobs?.[jobName];
    if (job?.permissions?.actions !== "read") {
      problems.push(`${jobName} must request actions: read for main scoping`);
    }
    if (!historyCheckoutMatches(job, jobName)) {
      problems.push(historyProblems[jobName]);
    }
    const steps = job?.steps ?? [];
    // `changes` delays every later job, so it runs on Bun without Node setup.
    const runtime = jobName === "changes" ? "bun" : "node";
    const selection = verifyDependencies(
      jobName,
      steps,
      "workspace selection",
      (step) => step.id === "scope",
      runtime
    );
    problems.push(...selection.problems);
    const scopeStep = steps[selection.checkIndex];
    const scopeRun =
      jobName === "check"
        ? checkScopeRun
        : "bun scripts/ci/ci-workspaces.ts scope";
    if (
      scopeStep?.run?.trim() !== scopeRun ||
      Object.hasOwn(scopeStep, "if") ||
      scopeStep["continue-on-error"] ||
      !scopeEnvMatches(scopeStep, jobName)
    ) {
      problems.push(
        `${jobName} must run workspace selection with the expected environment`
      );
    }
  }
  return problems;
};

const checkConfig = "tsconfig.check.json";
const scopeInputsFor = (workspaces: readonly string[]) => [
  "package.json",
  "bun.lock",
  "bunfig.toml",
  ".github/bun-cli/package.json",
  ".github/bun-cli/package-lock.json",
  "scripts/ci/ci-workspaces.ts",
  "scripts/ci/gate-cli.ts",
  "scripts/ci/image-scope.ts",
  "scripts/ci/install-bun.sh",
  checkConfig,
  "packages/github/vitest.config.ts",
  ...workspaces.map((directory) => `${directory}/package.json`),
];
const changesOutputProblems = (outputs: Job["outputs"]) => {
  const problems = changesScopeFlags.flatMap((flag) =>
    outputs?.[flag] === `\${{ steps.scope.outputs.${flag} }}`
      ? []
      : [`changes must export the ${flag} scope output`]
  );
  if (
    outputs?.images !== `\${{ steps.diff.outputs.images }}` ||
    Object.keys(outputs).length !== changesScopeFlags.length + 1
  ) {
    problems.push(
      "changes must export only images and the three e2e scope outputs"
    );
  }
  return problems;
};
const changesScopeProblems = (
  changes: Job | undefined,
  scopeInputs: readonly string[]
) => {
  const problems = [];
  const checkout = checkoutStep(changes)?.with;
  const patterns = String(checkout?.["sparse-checkout"]).trim().split(/\n\s*/u);
  for (const path of scopeInputs) {
    if (
      checkout?.["sparse-checkout-cone-mode"] !== false ||
      !patterns.some((pattern) => nodePath.matchesGlob(`/${path}`, pattern))
    ) {
      problems.push(`changes sparse checkout must include ${path}`);
    }
  }
  const imageScope = changes?.steps?.find((step) => step.id === "diff");
  if (
    imageScope?.run !==
      'bun scripts/ci/image-scope.ts --github-output "$BASE"' ||
    imageScope.env?.BASE !== `\${{ steps.scope.outputs.base }}` ||
    imageScope.if !== undefined
  ) {
    problems.push("changes must run image scope against the selected base");
  }
  return [...problems, ...changesOutputProblems(changes?.outputs)];
};

const sharedE2eStep = (step: Step) =>
  !Object.hasOwn(step, "if") && !Object.hasOwn(step, "continue-on-error");

const e2eSetupProblems = (job: Job | undefined, steps: readonly Step[]) => {
  const checkout = checkoutStep(job);
  const setup = steps.filter((step) =>
    /^(?:actions\/checkout|actions\/setup-node)@/u.test(String(step.uses))
  );
  const bunCount = steps.filter((step) => step.run === installBun).length;
  return job?.permissions?.contents === "read" &&
    !Object.hasOwn(job.permissions, "actions") &&
    checkout === steps[0] &&
    checkout?.with?.["persist-credentials"] === false &&
    !Object.hasOwn(checkout.with ?? {}, "fetch-depth") &&
    setup.length === 2 &&
    setup.every(sharedE2eStep) &&
    bunCount === 1
    ? []
    : ["e2e must share one shallow checkout, Node setup, and Bun setup"];
};

const e2eJobProblems = (job: Job | undefined) => {
  const steps = job?.steps ?? [];
  const problems = e2eSetupProblems(job, steps);
  if (!Array.isArray(job?.needs) || String(job.needs) !== "changes") {
    problems.push("e2e must depend only on changes");
  }
  if (job?.if !== e2eCondition || job["timeout-minutes"] !== 30) {
    problems.push(
      "e2e must use the combined suite scope and a 30-minute timeout"
    );
  }
  if (
    Object.hasOwn(job ?? {}, "continue-on-error") ||
    steps.some(
      (step) =>
        Object.hasOwn(step, "continue-on-error") ||
        step.id === "scope" ||
        String(step.run).includes("scripts/ci/ci-workspaces.ts scope")
    )
  ) {
    problems.push("e2e must reuse changes scope and fail on errors");
  }
  return problems;
};

const scopedJobProblems = (
  workflow: Workflow,
  scopeInputs: readonly string[]
) => {
  const problems = [
    ...scopeSelectionProblems(workflow),
    ...changesScopeProblems(workflow.jobs?.changes, scopeInputs),
    ...e2eJobProblems(workflow.jobs?.[e2eJob]),
  ];
  for (const jobName of coreJobs) {
    const steps = workflow.jobs?.[jobName]?.steps ?? [];
    if (
      !steps.some(
        (step) => step.uses === setupNode && step.with?.["node-version"] === 24
      ) ||
      !steps.some((_, index) => installConditionMatches(steps, index, jobName))
    ) {
      problems.push(`${jobName} must set up Node 24 and install dependencies`);
    }
  }
  return problems;
};

const rootManifest = Schema.fromJsonString(
  Schema.Struct({
    packageManager: Schema.optional(Schema.String),
    scripts: Schema.Struct({ lint: Schema.String }),
  })
);
const bunCliManifest = Schema.fromJsonString(
  Schema.Struct({ dependencies: Schema.Struct({ bun: Schema.String }) })
);
const bunCliLock = Schema.fromJsonString(
  Schema.Struct({
    packages: Schema.Struct({
      "node_modules/@oven/bun-linux-x64": Schema.Struct({
        version: Schema.String,
      }),
    }),
  })
);
// CI installs the bun-cli pin, which must be the exact Bun that writes bun.lock.
export const packageManagerProblems = (
  manifest: { readonly packageManager?: string | undefined },
  ciVersion: string
) => {
  if (!/^bun@\d+\.\d+\.\d+$/u.test(manifest.packageManager ?? "")) {
    return ["package.json must pin packageManager to an exact bun version"];
  }
  return manifest.packageManager === `bun@${ciVersion}`
    ? []
    : [".github/bun-cli/package.json must pin the packageManager version"];
};

// CI runs the anti-slop gate in lint rather than repeating it in verify.sh.
export const lintScriptProblems = (lint: string) =>
  // `||` or `;` anywhere in the chain can swallow its failure.
  !/\|\||;/u.test(lint) &&
  lint
    .split("&&")
    .some((command) => command.trim() === "node scripts/ci/ts-slop.ts")
    ? []
    : ["package.json lint must run scripts/ci/ts-slop.ts"];

// install-bun.sh reads only the lockfile, so nothing else catches a stale one.
export const lockedBunProblems = (locked: string, ciVersion: string) =>
  locked === ciVersion
    ? []
    : [".github/bun-cli/package-lock.json must lock the package.json version"];

const homeRenderProblems = (
  bases: readonly string[],
  dirs: readonly string[]
) => {
  const rendered = new Set(
    dirs.filter((dir) => /^deploy\/[^/]+\/base$/u.test(dir))
  );
  const listed = new Set(bases);
  return [
    ...[...rendered.difference(listed)].map(
      (dir) => `homeRenderBases must include ${dir}`
    ),
    ...[...listed.difference(rendered)].map(
      (dir) => `homeRenderBases lists ${dir}, which clusters/home omits`
    ),
  ];
};

export const workflowProblems = (
  workflow: Workflow,
  workspaces: readonly string[]
): string[] => [
  ...scopedJobProblems(workflow, scopeInputsFor(workspaces)),
  ...checkProblems(workflow.jobs?.check),
  ...renovateProblems(workflow),
  ...scopedUnitProblems(workflow.jobs?.tests),
  ...gateProblems(workflow),
  ...e2eSuiteProblems(workflow),
  ...imageProblems(workflow),
];

const needed = <A>(value: A | undefined, label: string): A => {
  if (value === undefined) {
    throw new Error(`missing fixture input: ${label}`);
  }
  return value;
};
const jobOf = (workflow: Workflow, name: string) =>
  needed(workflow.jobs?.[name], name);
const stepsOf = (workflow: Workflow, name: string) =>
  needed(jobOf(workflow, name).steps, `${name}.steps`);
const depsOf = (workflow: Workflow, name: string) =>
  dependencyList(needed(jobOf(workflow, name).needs, `${name}.needs`));
const stepOf = (
  workflow: Workflow,
  name: string,
  predicate: (step: Step) => boolean
) => needed(stepsOf(workflow, name).find(predicate), `${name} step`);
const missingUnitFixture = (workflow: Workflow) => {
  const copy = structuredClone(workflow);
  const job = jobOf(copy, "tests");
  job.steps = (job.steps ?? []).filter((step) => step.name !== unitStepName);
  return copy;
};

const missingUnitDependencyFixture = (workflow: Workflow) => {
  const copy = structuredClone(workflow);
  jobOf(copy, "ci").needs = depsOf(copy, "ci").filter((job) => job !== "tests");
  return copy;
};

const lateInstallFixture = (workflow: Workflow) => {
  const copy = structuredClone(workflow);
  const steps = stepsOf(copy, "check");
  const [install] = steps.splice(
    steps.findIndex(
      (step) =>
        step.run === frozenInstall || matchesMainHistoryInstall(step.run)
    ),
    1
  );
  steps.splice(
    steps.findIndex((step) =>
      String(step.run).includes("./scripts/verify.sh")
    ) + 1,
    0,
    needed(install, "dependency install")
  );
  return copy;
};

const missingNodeFixture = (workflow: Workflow) => {
  const copy = structuredClone(workflow);
  jobOf(copy, "check").steps = stepsOf(copy, "check").filter(
    (step) => !String(step.uses).startsWith("actions/setup-node@")
  );
  return copy;
};

const missingGalleryAxeFixture = (workflow: Workflow) => {
  const copy = structuredClone(workflow);
  const gallery = jobOf(copy, e2eJob);
  gallery.steps = (gallery.steps ?? []).filter(
    (step) => step.name !== galleryName
  );
  return copy;
};

const missingConsoleDisposableOptInFixture = (workflow: Workflow) => {
  const copy = structuredClone(workflow);
  const smoke = stepOf(
    copy,
    "console-runtime-e2e",
    (step) => step.run === "node apps/console/e2e/runtime/main.ts"
  );
  delete smoke.env?.CONSOLE_E2E_DISPOSABLE;
  return copy;
};

const emptyScope: ReturnType<WorkspaceSelector> = {
  console: false,
  deployer: false,
  knowledgePostgres: false,
  photos: false,
  photosRuntime: false,
  renovate: false,
  shellFixtures: false,
  typescriptFixtures: false,
  workspaces: [],
};
const fullScope: typeof emptyScope = {
  console: true,
  deployer: true,
  knowledgePostgres: true,
  photos: true,
  photosRuntime: true,
  renovate: false,
  shellFixtures: true,
  typescriptFixtures: true,
  workspaces: "all",
};
const unknownPackageScope: Partial<typeof emptyScope> = {
  photos: true,
  typescriptFixtures: true,
  workspaces: "all",
};
const scopeFixtures: readonly [
  readonly string[] | null,
  Partial<typeof emptyScope>,
][] = [
  [null, { ...fullScope, renovate: true }],
  [[], {}],
  [
    ["packages/design/src/panel.ts"],
    { console: true, workspaces: ["apps/console", "packages/design"] },
  ],
  [
    ["packages/pg/src/live.ts"],
    {
      console: true,
      knowledgePostgres: true,
      workspaces: [
        "apps/console",
        "apps/knowledge",
        "models/factory",
        "packages/pg",
      ],
    },
  ],
  [["packages/config/src/index.ts"], { workspaces: ["packages/config"] }],
  [
    ["packages/domain/src/pod.ts"],
    {
      console: true,
      knowledgePostgres: true,
      typescriptFixtures: true,
      workspaces: [
        "apps/console",
        "apps/knowledge",
        "apps/write-like-gavin",
        "deploy/deployer",
        "packages/api",
        "packages/domain",
        "packages/fixtures",
        "packages/k8s",
        "packages/knowledge-client",
        "packages/victoriametrics",
        "tools/apps-iac",
        "tools/bootstrap-iac",
        "tools/host-ops",
      ],
    },
  ],
  [
    ["packages/github/src/packages.ts"],
    {
      console: true,
      typescriptFixtures: true,
      workspaces: ["apps/console", "packages/fixtures"],
    },
  ],
  [["packages/unknown/src/index.ts"], unknownPackageScope],
  [["tsconfig.check.json"], { workspaces: "all" }],
  [["bun.lock"], fullScope],
  [["bunfig.toml"], fullScope],
  [["package.json"], fullScope],
  [[".npmrc"], fullScope],
  [[".github/workflows/ci.yaml"], fullScope],
  [["scripts/ci/ci-gates.ts"], { workspaces: ["scripts/ci"] }],
  [
    ["scripts/ci/vitest-sequencer.ts"],
    { typescriptFixtures: true, workspaces: ["scripts/ci"] },
  ],
  [["scripts/ci/ci-workspaces.ts"], fullScope],
  [["scripts/ci/gate-cli.ts"], fullScope],
  [["tsconfig.base.json"], fullScope],
  [
    ["apps/knowledge/tests/postgres/Dockerfile"],
    { knowledgePostgres: true, workspaces: ["apps/knowledge"] },
  ],
  [
    ["apps/photos/src/pilot.ts"],
    {
      photos: true,
      photosRuntime: true,
      workspaces: ["apps/photos"],
    },
  ],
  [["deploy/photos/tests/runtime.ts"], { photos: true, photosRuntime: true }],
  [["deploy/photos-archive/tests/runtime.ts"], {}],
  [
    ["deploy/loki/base/alloy.yaml"],
    { photos: true, typescriptFixtures: true, workspaces: ["scripts/ci"] },
  ],
  // #829 and #826: bases that clusters/home does not render.
  [
    [
      "deploy/kured/README.md",
      "deploy/kured/base/kustomization.yaml",
      "deploy/kured/base/upstream.yaml",
    ],
    { workspaces: ["scripts/ci"] },
  ],
  [
    ["deploy/nas-backup/README.md", "deploy/nas-backup/base/jobs.yaml"],
    { workspaces: ["scripts/ci"] },
  ],
  [
    [
      "deploy/kured/base/upstream.yaml",
      "clusters/home/base/kustomization.yaml",
    ],
    { photos: true, typescriptFixtures: true, workspaces: ["scripts/ci"] },
  ],
  [["deploy/knowledge/base/netpol.yaml"], { typescriptFixtures: true }],
  [["deploy/eso/base/eso.yaml"], { typescriptFixtures: true }],
  [
    ["deploy/components/labels/kustomization.yaml"],
    { photos: true, typescriptFixtures: true },
  ],
  [
    ["tools/resource-guard/build.ts"],
    { shellFixtures: false, typescriptFixtures: true },
  ],
  [
    ["tools/build-shims/install-main.ts"],
    { shellFixtures: false, typescriptFixtures: true },
  ],
  [
    ["apps/shared/tests/work-resource-guard.test.ts"],
    { shellFixtures: false, typescriptFixtures: true },
  ],
  [
    ["apps/shared/skills-lib.sh"],
    { shellFixtures: true, typescriptFixtures: true },
  ],
  [["deploy/example/tests/smoke.test.sh"], { shellFixtures: true }],
  [["scripts/run-shell-fixtures.sh"], { shellFixtures: true }],
  [
    ["scripts/ci/run-shell-fixtures.ts"],
    { shellFixtures: true, workspaces: ["scripts/ci"] },
  ],
  [
    ["scripts/ci/lanes.ts"],
    {
      photos: true,
      shellFixtures: true,
      typescriptFixtures: true,
      workspaces: ["scripts/ci"],
    },
  ],
  [["tools/postgres-ops/tests/fixture.test.ts"], { typescriptFixtures: true }],
  [
    ["tools/apps-iac/tests/stack.test.ts"],
    {
      deployer: true,
      typescriptFixtures: true,
      workspaces: ["deploy/deployer", "tools/apps-iac"],
    },
  ],
  [
    ["scripts/ci/verify-checks.ts"],
    { deployer: true, typescriptFixtures: true, workspaces: ["scripts/ci"] },
  ],
  [["scripts/verify.sh"], { deployer: true }],
  [["scripts/ci/verify.ts"], { deployer: true, workspaces: ["scripts/ci"] }],
  [
    ["packages/process/src/live.ts"],
    {
      deployer: true,
      knowledgePostgres: true,
      photos: true,
      shellFixtures: true,
      typescriptFixtures: true,
      workspaces: [
        "apps/console",
        "apps/hermes",
        "apps/knowledge",
        "deploy/deployer",
        "deploy/email-classifier",
        "deploy/image-policy",
        "packages/fixtures",
        "packages/process",
        "scripts/ci",
        "tools/apps-iac",
        "tools/bootstrap-iac",
        "tools/egress-smoke",
        "tools/failover-drill",
        "tools/host-ops",
        "tools/new-job",
        "tools/t3code",
        "tools/workspace",
      ],
    },
  ],
  [
    ["tools/fetch-pinned/src/pins.ts"],
    {
      photos: true,
      shellFixtures: true,
      typescriptFixtures: true,
      workspaces: ["tools/fetch-pinned"],
    },
  ],
  [["renovate.json"], { renovate: true, workspaces: ["tools/fetch-pinned"] }],
  [
    ["scripts/ci/manifest-smoke.ts"],
    { console: false, workspaces: ["scripts/ci"] },
  ],
  [
    ["docs/console/architecture.md", "apps/console-other/source.ts"],
    { console: false, workspaces: [] },
  ],
  [
    ["apps/knowledge-embedder/src/app.ts"],
    { console: false, workspaces: ["apps/knowledge-embedder"] },
  ],
  [
    ["apps/console/web/src/shell.ts"],
    { console: true, workspaces: ["apps/console"] },
  ],
  [
    ["deploy/console/base/rbac.yaml"],
    {
      console: true,
      photos: true,
      typescriptFixtures: true,
      workspaces: ["apps/console", "packages/k8s"],
    },
  ],
];

const shaA = "a".repeat(40);
const shaB = "b".repeat(40);
interface LookupResponse {
  readonly status: number;
  readonly stdout: string;
}
const stubExec =
  (responses: Readonly<Record<string, LookupResponse>>) =>
  (command: string, args: string[]) => {
    const key = `${command} ${args[0] ?? ""}`.trim();
    const response = responses[key];
    if (response === undefined) {
      return Effect.die(`Unexpected command: ${command} ${args.join(" ")}`);
    }
    return response.status === 0
      ? Effect.succeed(response.stdout)
      : Effect.fail(response.status);
  };
const baseFixtures: readonly [
  string,
  Readonly<Record<string, string>>,
  Readonly<Record<string, LookupResponse>>,
  string | null,
][] = [
  [
    "pr valid base",
    { GITHUB_EVENT_NAME: "pull_request", PR_BASE: shaA },
    {},
    shaA,
  ],
  ["pr missing base", { GITHUB_EVENT_NAME: "pull_request" }, {}, null],
  [
    "main push uses last green push sha and skips pull_request runs",
    { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/main" },
    {
      "gh run": {
        status: 0,
        stdout: JSON.stringify([
          { event: "pull_request", headSha: shaB },
          { event: "push", headSha: shaA },
        ]),
      },
      "git merge-base": { status: 0, stdout: "" },
      "git rev-parse": { status: 0, stdout: `${shaB}\n` },
    },
    shaA,
  ],
  [
    "main push with no prior green run falls back to full",
    { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/main" },
    { "gh run": { status: 0, stdout: "[]" } },
    null,
  ],
  [
    "main push with only pull_request runs falls back to full",
    { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/main" },
    {
      "gh run": {
        status: 0,
        stdout: JSON.stringify([{ event: "pull_request", headSha: shaA }]),
      },
    },
    null,
  ],
  [
    "main push with gh failure falls back to full",
    { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/main" },
    { "gh run": { status: 1, stdout: "" } },
    null,
  ],
  [
    "main push where HEAD matches last green falls back to full",
    { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/main" },
    {
      "gh run": {
        status: 0,
        stdout: JSON.stringify([{ event: "push", headSha: shaA }]),
      },
      "git rev-parse": { status: 0, stdout: `${shaA}\n` },
    },
    null,
  ],
  [
    "main push where base commit is not an ancestor falls back to full",
    { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/main" },
    {
      "gh run": {
        status: 0,
        stdout: JSON.stringify([{ event: "push", headSha: shaA }]),
      },
      "git merge-base": { status: 1, stdout: "" },
      "git rev-parse": { status: 0, stdout: `${shaB}\n` },
    },
    null,
  ],
  [
    "non-main push falls back to full",
    { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/other" },
    {},
    null,
  ],
  [
    "schedule falls back to full without calling gh",
    { GITHUB_EVENT_NAME: "schedule", GITHUB_REF: "refs/heads/main" },
    {},
    null,
  ],
  [
    "workflow_dispatch falls back to full without calling gh",
    { GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_REF: "refs/heads/main" },
    {},
    null,
  ],
];

const checkFixtureStep = (workflow: Workflow) =>
  stepOf(workflow, "check", (step) => step.name === checkStepName);

const e2eSuiteFixtures = (workflow: Workflow): [Workflow, string][] => {
  const uploaderName = e2eTrainingSteps[4].name;
  const uploader = (copy: Workflow) =>
    stepOf(copy, e2eJob, (step) => step.name === uploaderName);
  const rotatedUpload = structuredClone(workflow);
  const rotateSha = (sha: string) =>
    (sha.startsWith("a") ? "b" : "a").repeat(40);
  const rotatedUploader = uploader(rotatedUpload);
  Object.assign(rotatedUploader, {
    uses: rotatedUploader.uses?.replace(/[0-9a-f]{40}$/u, rotateSha),
  });
  deepStrictEqual(e2eSuiteProblems(rotatedUpload), []);
  const fixtures = (
    [
      [postgresStartName, "e2e must run scoped Start Postgres"],
      [photosPrefetchName, "e2e must run scoped Prefetch pinned Photos images"],
      [consoleSetupName, "e2e must install headless Chromium once"],
      [galleryName, galleryName],
      [consolePerfName, "Console production gate must run"],
      ...e2eTrainingSteps.map(({ name }) => [name, name] as const),
      ...e2eRuntimeSteps.map(([name]) => [name, name] as const),
    ] as const
  ).map(([key, problem]): [Workflow, string] => {
    const copy = structuredClone(workflow);
    delete stepOf(copy, e2eJob, (step) => step.name === key || step.run === key)
      .if;
    return [copy, problem];
  });
  for (const run of [
    frozenInstall,
    `${frozenInstall} --filter photos`,
    e2eInstall.replace(
      " && needs.changes.outputs.knowledge_postgres == 'false'",
      ""
    ),
  ]) {
    const copy = structuredClone(workflow);
    stepOf(copy, e2eJob, (step) => step.run === e2eInstall).run = run;
    fixtures.push([
      copy,
      `e2e must install dependencies before ${consoleSetupName}`,
    ]);
  }
  for (const uses of [
    undefined,
    "actions/upload-artifact@v4",
    `actions/download-artifact@${"a".repeat(40)}`,
  ]) {
    const copy = structuredClone(workflow);
    Object.assign(uploader(copy), { uses });
    fixtures.push([copy, uploaderName]);
  }
  const latePrefetch = structuredClone(workflow);
  const steps = stepsOf(latePrefetch, e2eJob);
  const index = steps.findIndex((step) => step.name === photosPrefetchName);
  steps.push(...steps.splice(index, 1));
  fixtures.push([
    latePrefetch,
    "e2e must run scoped Prefetch pinned Photos images",
  ]);
  const missingWebBuilt = structuredClone(workflow);
  delete stepOf(missingWebBuilt, e2eJob, (step) => step.name === galleryName)
    .env?.CONSOLE_WEB_BUILT;
  fixtures.push([missingWebBuilt, galleryName]);
  for (const { name } of e2eTrainingSteps.slice(2, 4)) {
    const copy = structuredClone(workflow);
    delete stepOf(copy, e2eJob, (step) => step.name === name).env
      ?.CONSOLE_WEB_BUILT;
    fixtures.push([copy, name]);
  }
  const galleryPerf = structuredClone(workflow);
  stepOf(galleryPerf, e2eJob, (step) => step.name === consolePerfName).env = {
    VITE_CONSOLE_GALLERY: "true",
  };
  fixtures.push([galleryPerf, "Console production gate must run"]);
  const missingDatabase = structuredClone(workflow);
  delete stepOf(
    missingDatabase,
    e2eJob,
    (step) => step.name === knowledgePostgresName
  ).env?.DATABASE_URL;
  fixtures.push([missingDatabase, knowledgePostgresName]);
  const missingPhotosTimeout = structuredClone(workflow);
  delete stepOf(
    missingPhotosTimeout,
    e2eJob,
    (step) => step.name === photosRuntimeName
  )["timeout-minutes"];
  fixtures.push([missingPhotosTimeout, photosRuntimeName]);
  const earlyPerf = structuredClone(workflow);
  const earlyPerfSteps = stepsOf(earlyPerf, e2eJob);
  const perfIndex = earlyPerfSteps.findIndex(
    (step) => step.name === consolePerfName
  );
  const galleryIndex = earlyPerfSteps.findIndex(
    (step) => step.name === galleryName
  );
  earlyPerfSteps.splice(
    galleryIndex + 1,
    0,
    ...earlyPerfSteps.splice(perfIndex, 1)
  );
  fixtures.push([earlyPerf, "Console production gate must run"]);
  const lateTraining = structuredClone(workflow);
  const trainingSteps = stepsOf(lateTraining, e2eJob);
  trainingSteps.splice(
    perfIndex,
    0,
    ...trainingSteps.splice(galleryIndex + 1, 1)
  );
  fixtures.push([lateTraining, e2eTrainingSteps[0].name]);
  const optionalTraining = structuredClone(workflow);
  stepOf(
    optionalTraining,
    e2eJob,
    (step) => step.name === e2eTrainingSteps[1].name
  )["continue-on-error"] = true;
  fixtures.push([optionalTraining, e2eTrainingSteps[1].name]);
  const missingTrainingDatabase = structuredClone(workflow);
  delete stepOf(
    missingTrainingDatabase,
    e2eJob,
    (step) => step.name === e2eTrainingSteps[3].name
  ).env?.CONSOLE_TRAINING_DATABASE_URL;
  fixtures.push([missingTrainingDatabase, e2eTrainingSteps[3].name]);
  const earlyRuntime = structuredClone(workflow);
  const runtimeSteps = stepsOf(earlyRuntime, e2eJob);
  const runtimeIndex = runtimeSteps.findIndex(
    (step) => step.name === photosRuntimeName
  );
  runtimeSteps.splice(perfIndex, 0, ...runtimeSteps.splice(runtimeIndex, 1));
  fixtures.push([earlyRuntime, photosRuntimeName]);
  const fullKnowledge = structuredClone(workflow);
  stepOf(
    fullKnowledge,
    e2eJob,
    (step) => step.name === knowledgePostgresName
  ).run = "npm test -w apps/knowledge";
  fixtures.push([fullKnowledge, knowledgePostgresName]);
  const extraOutput = structuredClone(workflow);
  needed(jobOf(extraOutput, "changes").outputs, "changes outputs").workspaces =
    workspaceOutput;
  fixtures.push([
    extraOutput,
    "changes must export only images and the three e2e scope outputs",
  ]);
  return fixtures;
};

const checkEnvFixtures = (workflow: Workflow) =>
  Object.keys(checkEnv).map((name): [Workflow, string] => {
    const copy = structuredClone(workflow);
    delete checkFixtureStep(copy).env?.[name];
    return [copy, `check must pass ${name} to the combined checks`];
  });

const checkStepFixtures = (workflow: Workflow): [Workflow, string][] => {
  const fixtures = (
    [
      ['exit "$status"', "exit 0"],
      ['./node_modules/.bin/oxlint . || return "$?"', "true"],
      ["node scripts/ci/ts-slop.ts &", "true &"],
      [`${knipCommand} &`, "true &"],
      ['wait "$slop_pid" || lint_status=$?', "true"],
      ['wait "$knip_pid" || lint_status=$?', "true"],
      ['run_lint & pids+=("$!")', "run_lint"],
      ['run_validation & pids+=("$!")', "run_validation"],
      ['run_typecheck & pids+=("$!")', "run_typecheck"],
      ["./scripts/verify.sh", "true"],
      ['"$CI_WORKSPACES" !=', '"$CI_WORKSPACES" =='],
      ['"$CI_SHELL_FIXTURES" !=', '"$CI_SHELL_FIXTURES" =='],
      [skillsBuild, "true"],
      [shellFixtureStep, "true"],
    ] as const
  ).map(([command, replacement]): [Workflow, string] => {
    const copy = structuredClone(workflow);
    const step = checkFixtureStep(copy);
    step.run = String(step.run).replace(command, replacement);
    return [copy, checkRunProblem];
  });
  for (const field of ["if", "continue-on-error"] as const) {
    const copy = structuredClone(workflow);
    checkFixtureStep(copy)[field] = field === "if" ? "false" : true;
    fixtures.push([copy, checkRunProblem]);
  }
  const shallow = structuredClone(workflow);
  needed(checkoutStep(shallow.jobs?.check)?.with, "check checkout")[
    "fetch-depth"
  ] = 2;
  const earlySave = structuredClone(workflow);
  const steps = stepsOf(earlySave, "check");
  steps.unshift(
    ...steps.splice(
      steps.findIndex((step) => step.name === "Save TypeScript build info"),
      1
    )
  );
  return [
    ...fixtures,
    [shallow, checkHistoryProblem],
    [earlySave, checkCacheProblem],
  ];
};

const parallelStepFixtures = (workflow: Workflow): [Workflow, string][] =>
  (
    [
      [
        e2eJob,
        consoleSetupName,
        'wait "$build_pid" || status=$?',
        'wait "$build_pid" || true',
        "e2e must install headless Chromium once",
      ],
      [
        e2eJob,
        consoleSetupName,
        chromiumInstall,
        "npx playwright install --no-shell chromium",
        "e2e must install headless Chromium once",
      ],
      [
        "tests",
        unitStepName,
        'wait "$pid" || status=$?',
        'wait "$pid" || true',
        unitStepProblem,
      ],
      [
        "tests",
        unitStepName,
        `${unitTestCommand} || status=$?`,
        `${unitTestCommand} & pids+=("$!")`,
        unitStepProblem,
      ],
      [
        "tests",
        unitStepName,
        unitFixtureRun(tsFixtureRun),
        `${rootTestsPassedEnv} ${tsFixtureRun} & pids+=("$!")`,
        unitStepProblem,
      ],
    ] as const
  ).map(([job, name, before, after, message]) => {
    const copy = structuredClone(workflow);
    const step = stepOf(copy, job, (candidate) => candidate.name === name);
    step.run = String(step.run).replace(before, after);
    return [copy, message];
  });

const movedUnitStepFixtures = (workflow: Workflow): [Workflow, string][] =>
  [
    [photosFixtureStep, "npm test -w apps/photos"],
    ...knowledgeEvalCommands.map((command) => [command, "true"] as const),
  ].map(([command, replacement]) => {
    const copy = structuredClone(workflow);
    const step = stepOf(
      copy,
      "tests",
      (candidate) => candidate.name === unitStepName
    );
    step.run = String(step.run).replace(command, replacement);
    return [copy, unitStepProblem];
  });

const typeScriptUnitFixtures = (workflow: Workflow): [Workflow, string][] => {
  const changes: readonly ((step: Step) => void)[] = [
    (step) => {
      step.run = String(step.run).replace(
        rootTestSuccessCondition,
        'if [[ "$CI_WORKSPACES" == all ]]; then'
      );
    },
    (step) => {
      step.run = String(step.run).replace(
        rootTestSuccessCondition,
        'if [[ "$status" == 0 ]]; then'
      );
    },
    (step) => {
      step.run = String(step.run).replace(
        'elif [[ "$status" == 0 ]]; then',
        "else"
      );
    },
    (step) => {
      step.run = String(step.run).replace(`${passedWorkspacesEnv} `, "");
    },
    (step) => {
      step.run = String(step.run).replace(tsFixtureRun, "true");
    },
    (step) => {
      step.run = String(step.run).replace(
        'if [[ "$CI_TYPESCRIPT_FIXTURES" != false ]]; then',
        'if [[ "$CI_WORKSPACES" != all && "$CI_TYPESCRIPT_FIXTURES" != false ]]; then'
      );
    },
    (step) => {
      step["continue-on-error"] = true;
    },
    (step) => {
      delete step.env?.CI_FIXTURE_SUITES;
    },
  ];
  return changes.map((change) => {
    const copy = structuredClone(workflow);
    change(stepOf(copy, "tests", (step) => step.name === unitStepName));
    return [copy, unitStepProblem];
  });
};

const classifierDependencyFixtures = (
  workflow: Workflow
): [Workflow, string][] =>
  [fullSuiteScope, classifierWorkspaceScope].map((condition) => {
    const copy = structuredClone(workflow);
    stepOf(copy, "tests", installsClassifierDependencies).if = condition;
    return [copy, classifierDependenciesProblem];
  });
const checkReleaseFixtures = (
  workflow: Workflow,
  release: Workflow,
  workspaces: readonly string[]
) => {
  const misplacedJobMessage = "ci must not allocate a runner for image release";
  for (const name of ["stage", "publish"]) {
    const misplaced = { ...workflow, jobs: { ...workflow.jobs, [name]: {} } };
    if (
      !workflowProblems(misplaced, workspaces).includes(misplacedJobMessage)
    ) {
      throw new Error(`misplaced ${name} regression fixture was not caught`);
    }
  }
  const stagePush = (copy: Workflow) =>
    needed(
      stepOf(copy, "stage", (step) => step.id === "push").with,
      "stage push"
    );
  const stageChanges: readonly [(copy: Workflow) => unknown, string][] = [
    [
      (copy) => (jobOf(copy, "bind").if = "always()"),
      "bind must record exact image digests only after publication",
    ],
    [
      (copy) => (stagePush(copy).tags = "ghcr.io/example:latest"),
      "stage must push by digest",
    ],
    [
      (copy) => (stagePush(copy).outputs = "type=registry"),
      "stage must push by digest",
    ],
    [
      (copy) =>
        (jobOf(copy, "publish").needs = depsOf(copy, "publish").filter(
          (job) => job !== "stage"
        )),
      "publish must wait for stage",
    ],
    [
      (copy) =>
        (jobOf(copy, "publish").if = String(jobOf(copy, "publish").if).replace(
          "needs.stage.result",
          "x"
        )),
      "publish must wait for stage",
    ],
    [
      (copy) => {
        const sign = stepOf(
          copy,
          "publish",
          (step) => step.run === publishCommand
        );
        sign.run = `${publishCommand} --dry-run`;
      },
      "publish must run the staged image release script",
    ],
    [
      (copy) => (stepOf(copy, "stage", (step) => step.id === "push").if = true),
      "stage must push by digest",
    ],
    [
      (copy) => {
        const login = stepOf(
          copy,
          "stage",
          (step) => step.uses?.startsWith("docker/login-action@") === true
        );
        login.if = true;
      },
      "stage must log in and generate metadata",
    ],
    [
      (copy) =>
        (stepOf(copy, "stage", (step) => step.id === "record").if = buildOnly),
      "stage must record and upload a digest artifact",
    ],
    [
      (copy) =>
        (stepOf(
          copy,
          "stage",
          (step) => step.uses?.startsWith("actions/upload-artifact@") === true
        ).if = buildOnly),
      "stage must record and upload a digest artifact",
    ],
    [
      (copy) => {
        delete needed(
          jobOf(copy, "publish").permissions,
          "publish permissions"
        )["id-token"];
      },
      "publish must run the staged image release script with the signing identity",
    ],
    [
      (copy) => (jobOf(copy, "stage").needs = ["changes", "check"]),
      "stage must run",
    ],
    [
      (copy) =>
        (needed(jobOf(copy, "stage").permissions, "image permissions")[
          "id-token"
        ] = "write"),
      "stage must not hold a signing identity",
    ],
    [
      (copy) => stepsOf(copy, "stage").push({ run: "cosign sign --yes image" }),
      "stage must not sign, attest or tag",
    ],
    [
      (copy) =>
        stepsOf(copy, "stage").push({
          run: "docker buildx imagetools create image",
        }),
      "stage must not sign, attest or tag",
    ],
    [
      (copy) => stepsOf(copy, "stage").push({ run: publishCommand }),
      "stage must not sign, attest or tag",
    ],
    [(copy) => (jobOf(copy, "stage").if = "always()"), "stage must run"],
    [
      (copy) => (jobOf(copy, "stage")["runs-on"] = "ubuntu-latest"),
      "stage must opt in only for trusted main pushes",
    ],
    [
      (copy) => (jobOf(copy, "publish")["runs-on"] = "homelab-runner"),
      "publish must sign on a GitHub-hosted runner",
    ],
    [
      (copy) => (jobOf(copy, "changes").if = "always()"),
      "release scope must run only after successful main CI",
    ],
    [
      (copy) => (copy.concurrency = { group: releaseConcurrency.group }),
      "release must queue eligible main CI",
    ],
    [
      (copy) => (copy.concurrency = { group: "release-main", queue: "max" }),
      "release must queue eligible main CI",
    ],
  ];
  for (const [change, expected] of stageChanges) {
    const copy = structuredClone(release);
    change(copy);
    if (
      !stagedImageProblems(copy).some((problem) => problem.includes(expected))
    ) {
      throw new Error(`missing release regression fixture: ${expected}`);
    }
  }
};

const checkWorkflowFixtures = (
  workflow: Workflow,
  workspaces: readonly string[],
  directories: readonly string[]
) => {
  const fixtureSuite = needed(vitestFixtureSuites[0], "Vitest fixture suite");
  for (const [fixture, expected] of [
    ...migratedVitestFixtures.flatMap(([, ...paths]) =>
      paths.map(
        (path) =>
          [path, `TypeScript fixtures must run ${path} with Vitest`] as const
      )
    ),
    [fixtureSuite, `TypeScript fixtures must include ${fixtureSuite}`],
  ] as const) {
    const commands = tsFixtureCommands.map((command) =>
      command.replace(fixture, "")
    );
    if (
      !tsFixtureCommandProblems(commands).some((problem) =>
        problem.includes(expected)
      )
    ) {
      throw new Error(`missing fixture command was not caught: ${expected}`);
    }
  }
  const fixtures: [Workflow, string][] = [
    [missingUnitFixture(workflow), "Unit tests (including Console)"],
    [missingUnitDependencyFixture(workflow), "ci must depend on tests"],
    [lateInstallFixture(workflow), "install dependencies before verify.sh"],
    [missingNodeFixture(workflow), "set up pinned Node 24"],
    ...typeScriptUnitFixtures(workflow),
    [missingGalleryAxeFixture(workflow), "Console Gallery keyboard and axe"],
    ...parallelStepFixtures(workflow),
    ...checkEnvFixtures(workflow),
    ...checkStepFixtures(workflow),
    ...e2eSuiteFixtures(workflow),
    ...classifierDependencyFixtures(workflow),
  ];
  for (const name of [
    "Read Renovate version",
    "Install Renovate CLI",
    "Dry run",
  ]) {
    const unscoped = structuredClone(workflow);
    delete stepOf(unscoped, "check", (step) => step.name === name).if;
    fixtures.push([unscoped, renovateProblem]);
  }
  const optionalRenovate = structuredClone(workflow);
  stepOf(optionalRenovate, "check", (step) => step.run === renovateValidator)[
    "continue-on-error"
  ] = true;
  fixtures.push([optionalRenovate, renovateProblem]);
  const missingScopedFixtures = structuredClone(workflow);
  const scopedUnit = stepOf(
    missingScopedFixtures,
    "tests",
    (step) => step.name === unitStepName
  );
  scopedUnit.if = workspaceScope;
  fixtures.push([missingScopedFixtures, "Unit tests (including Console)"]);
  const unpinnedScopedFixtures = structuredClone(workflow);
  stepOf(
    unpinnedScopedFixtures,
    "tests",
    (step) => step.if === fixtureToolsScope
  ).if = false;
  fixtures.push([unpinnedScopedFixtures, unitToolsProblem]);
  {
    const name = e2eJob;
    const unscoped = structuredClone(workflow);
    delete jobOf(unscoped, name).if;
    fixtures.push([unscoped, `e2e must use the combined suite scope`]);
    const independent = structuredClone(workflow);
    delete jobOf(independent, name).needs;
    fixtures.push([independent, `${name} must depend only on changes`]);
    const missing = structuredClone(workflow);
    jobOf(missing, "ci").needs = depsOf(missing, "ci").filter(
      (dependency) => dependency !== name
    );
    fixtures.push([missing, `ci must depend on ${name}`]);
    for (const keptResult of [0, 1]) {
      const rejectedResult = structuredClone(workflow);
      const step = needed(
        aggregateStep(rejectedResult.jobs ?? {}),
        "ci aggregate"
      );
      const test = resultTest(name);
      step.run = String(step.run).replace(
        test,
        needed(test.split(" || ")[keptResult], "aggregate result")
      );
      fixtures.push([
        rejectedResult,
        `ci must require ${name} to succeed or be skipped`,
      ]);
    }
  }
  const partialSmokeInstall = structuredClone(workflow);
  stepOf(partialSmokeInstall, e2eJob, (step) => step.run === e2eInstall).run =
    `${frozenInstall} --production --filter ./apps/photos`;
  fixtures.push([partialSmokeInstall, "e2e must install dependencies before"]);
  const earlyPhotosRunner = structuredClone(workflow);
  const photosSteps = stepsOf(earlyPhotosRunner, "tests");
  const photosRunnerIndex = photosSteps.findIndex(
    (step) => step.name === unitStepName
  );
  const photosToolsIndex = photosSteps.findIndex((step) =>
    String(step.run).includes(installPinnedTools)
  );
  photosSteps.splice(
    photosToolsIndex,
    0,
    ...photosSteps.splice(photosRunnerIndex, 1)
  );
  const mainAggregator = structuredClone(workflow);
  jobOf(mainAggregator, "ci").if = "always()";
  fixtures.push(
    ...movedUnitStepFixtures(workflow),
    [earlyPhotosRunner, unitToolsProblem],
    [mainAggregator, "ci must run only for PRs"]
  );
  const install = (steps: Step[]) =>
    needed(
      steps.find(
        (step) =>
          step.run === frozenInstall || matchesMainHistoryInstall(step.run)
      ),
      "fixture install"
    );
  const installChanges: readonly ((steps: Step[]) => unknown)[] = [
    (steps) => (install(steps).if = "false"),
    (steps) => (install(steps).run = "bun install"),
    (steps) =>
      (install(steps).run = String(install(steps).run).replace(
        `${installBun} &&\n`,
        ""
      )),
    (steps) =>
      (install(steps).run = String(install(steps).run).replace(
        installBun,
        "npm install --global bun"
      )),
  ];
  for (const change of installChanges) {
    const copy = structuredClone(workflow);
    change(stepsOf(copy, "check"));
    fixtures.push([copy, "check must install dependencies before verify.sh"]);
  }
  const earlyPinnedTools = structuredClone(workflow);
  const checkSteps = stepsOf(earlyPinnedTools, "check");
  const pinnedIndex = checkSteps.findIndex((step) =>
    String(step.run).includes(installPinnedTools)
  );
  checkSteps.unshift(...checkSteps.splice(pinnedIndex, 1));
  fixtures.push([earlyPinnedTools, checkScopeOrderProblem]);
  for (const name of strictlyRequiredJobs) {
    const missing = structuredClone(workflow);
    jobOf(missing, "ci").needs = depsOf(missing, "ci").filter(
      (job) => job !== name
    );
    fixtures.push([missing, `ci must depend on ${name}`]);
    const serialized = structuredClone(workflow);
    jobOf(serialized, name).needs = ["check"];
    fixtures.push([serialized, `${name} must start independently`]);
  }
  const missingScopeOutput = structuredClone(workflow);
  delete jobOf(missingScopeOutput, "changes").outputs?.photos_runtime;
  fixtures.push([
    missingScopeOutput,
    "changes must export the photos_runtime scope output",
  ]);
  for (const name of ["changes", "check", "tests"] as const) {
    const withoutHistoryFetch = structuredClone(workflow);
    const steps = stepsOf(withoutHistoryFetch, name);
    const idx = steps.findIndex(
      (step) =>
        step.run === mainHistoryFetch || matchesMainHistoryInstall(step.run)
    );
    steps.splice(idx, 1);
    fixtures.push([withoutHistoryFetch, historyProblems[name]]);
  }
  const missingScopeManifest = structuredClone(workflow);
  const sparse = needed(
    checkoutStep(jobOf(missingScopeManifest, "changes"))?.with,
    "sparse checkout"
  );
  sparse["sparse-checkout"] = String(sparse["sparse-checkout"]).replace(
    "/apps/*/package.json",
    ""
  );
  fixtures.push([
    missingScopeManifest,
    "changes sparse checkout must include apps/console/package.json",
  ]);
  const imageChanges: readonly [(copy: Workflow) => unknown, string][] = [
    [(copy) => (jobOf(copy, "image").if = "always()"), "image must run"],
    [
      (copy) => (jobOf(copy, "image").needs = ["changes", "check"]),
      "image must run",
    ],
    [
      (copy) =>
        (needed(jobOf(copy, "image").permissions, "image permissions")[
          "id-token"
        ] = "write"),
      "image must not hold a signing identity",
    ],
    [
      (copy) => stepsOf(copy, "image").push({ run: "cosign sign --yes image" }),
      "image must not sign, attest or tag",
    ],
    [
      (copy) =>
        stepsOf(copy, "image").push({
          run: "docker buildx imagetools create image",
        }),
      "image must not sign, attest or tag",
    ],
    [
      (copy) => stepsOf(copy, "image").push({ run: publishCommand }),
      "image must not sign, attest or tag",
    ],
    [
      (copy) =>
        (jobOf(copy, "ci").needs = depsOf(copy, "ci").filter(
          (job) => job !== "image"
        )),
      "ci must depend on image",
    ],
    [
      (copy) => {
        const step = stepOf(
          copy,
          "image",
          (candidate) =>
            candidate.uses?.startsWith("docker/build-push-action@") === true
        );
        needed(step.with, "build-only inputs").push = true;
      },
      "image must build without push",
    ],
    [
      (copy) => Object.assign(needed(copy.jobs, "CI jobs"), { build: {} }),
      "ci.yaml must have exactly changes, check, tests, e2e, image, and ci",
    ],
  ];
  for (const [change, expected] of imageChanges) {
    const copy = structuredClone(workflow);
    change(copy);
    fixtures.push([copy, expected]);
  }
  for (const [fixture, expected] of fixtures) {
    if (
      !workflowProblems(fixture, workspaces).some((problem) =>
        problem.includes(expected)
      )
    ) {
      throw new Error(
        `missing-gate regression fixture was not caught: ${expected}`
      );
    }
  }
  const renderFixtures: readonly [readonly string[], string][] = [
    [homeRenderBases.slice(1), `must include ${homeRenderBases[0]}`],
    [[...homeRenderBases, "deploy/kured/base"], "lists deploy/kured/base"],
  ];
  for (const [bases, expected] of renderFixtures) {
    if (
      !homeRenderProblems(bases, directories).some((problem) =>
        problem.includes(expected)
      )
    ) {
      throw new Error(`stale home render list was not caught: ${expected}`);
    }
  }
};

const checkRuntimeFixtures = (e2e: Workflow) => {
  const sharedWithOptions = tsFixtureCommands.map((command) =>
    command.replace(sharedFixture, `--reporter=dot ${sharedFixture}`)
  );
  if (tsFixtureCommandProblems(sharedWithOptions).length) {
    throw new Error("Vitest fixture with additional options was rejected");
  }
  const missingRuntimeDependency = structuredClone(e2e);
  jobOf(missingRuntimeDependency, "e2e").needs = depsOf(
    missingRuntimeDependency,
    "e2e"
  ).filter((job) => job !== "console-runtime-e2e");
  const runtimeFixtures: readonly [Workflow, string][] = [
    [
      missingConsoleDisposableOptInFixture(e2e),
      "Console runtime smoke must opt in to its disposable Kind cluster",
    ],
    [missingRuntimeDependency, "e2e check must depend on console-runtime-e2e"],
  ];
  for (const [fixture, expected] of runtimeFixtures) {
    if (
      !runtimeGateProblems(fixture).some((problem) =>
        problem.includes(expected)
      )
    ) {
      throw new Error(
        `missing-e2e-gate regression fixture was not caught: ${expected}`
      );
    }
  }
};

export const checkCiGates = Effect.fnUntraced(function* checkCiGates(
  repo: string
) {
  const fs = yield* FileSystem.FileSystem;
  const readWorkflow = (path: string) =>
    fs
      .readFileString(nodePath.join(repo, path))
      .pipe(Effect.flatMap((text) => parseWorkflow(path, text)));
  const ciPath = ".github/workflows/ci.yaml";
  const releasePath = ".github/workflows/release.yaml";
  const e2ePath = ".github/workflows/e2e.yaml";
  const workflow = yield* readWorkflow(ciPath);
  const release = yield* readWorkflow(releasePath);
  const e2e = yield* readWorkflow(e2ePath);
  const { scopeForPaths, workspaces } = yield* loadWorkspaceScope(repo);
  const directories = yield* kustomizedDirs(repo, "clusters/home");
  const manifest = yield* Schema.decodeEffect(rootManifest)(
    yield* fs.readFileString(nodePath.join(repo, "package.json"))
  );
  const bunCli = yield* Schema.decodeEffect(bunCliManifest)(
    yield* fs.readFileString(
      nodePath.join(repo, ".github/bun-cli/package.json")
    )
  );
  const bunLock = yield* Schema.decodeEffect(bunCliLock)(
    yield* fs.readFileString(
      nodePath.join(repo, ".github/bun-cli/package-lock.json")
    )
  );
  const problems = [
    ...jobTimeoutProblems(ciPath, workflow),
    ...jobTimeoutProblems(releasePath, release),
    ...stagedImageProblems(release),
    ...jobTimeoutProblems(e2ePath, e2e),
    ...workflowProblems(workflow, workspaces),
    ...kindSeparationProblems(workflow),
    ...runtimeGateProblems(e2e),
    ...homeRenderProblems(homeRenderBases, directories),
    ...packageManagerProblems(manifest, bunCli.dependencies.bun),
    ...lintScriptProblems(manifest.scripts.lint),
    ...lockedBunProblems(
      bunLock.packages["node_modules/@oven/bun-linux-x64"].version,
      bunCli.dependencies.bun
    ),
  ];
  if (problems.length > 0) {
    return problems;
  }
  yield* Effect.try({
    catch: (cause) => new CiGateFailure({ cause, message: String(cause) }),
    try: () => {
      for (const [paths, expected] of scopeFixtures) {
        deepStrictEqual(
          scopeForPaths(paths),
          { ...emptyScope, ...expected },
          paths?.join(", ") ?? "full scope"
        );
      }
      checkWorkflowFixtures(workflow, workspaces, directories);
      checkReleaseFixtures(workflow, release, workspaces);
      checkRuntimeFixtures(e2e);
    },
  });
  for (const [label, env, responses, expected] of baseFixtures) {
    const base = yield* resolveBaseCommit(env, stubExec(responses));
    if (base !== expected) {
      return yield* new CiGateFailure({
        message: `base fixture ${label}: expected ${expected}, received ${base}`,
      });
    }
  }
  return problems;
});

if (isMain(import.meta.url)) {
  NodeRuntime.runMain(
    checkCiGates(process.cwd()).pipe(
      Effect.flatMap((problems) =>
        Effect.gen(function* reportCiGates() {
          if (problems.length > 0) {
            yield* Console.error(`ci gates: ${problems.length} problem(s)`);
            for (const problem of problems) {
              yield* Console.error(`  ${problem}`);
            }
            yield* setExitCode(1);
          } else {
            yield* Console.log(
              "ci gates: required Console and fixture gates present and enforced"
            );
          }
        })
      ),
      Effect.matchEffect({
        onFailure: (error) =>
          Console.error(`ci gates: ${error.message}`).pipe(
            Effect.andThen(setExitCode(1))
          ),
        onSuccess: () => Effect.void,
      }),
      Effect.provide(NodeServices.layer)
    )
  );
}
