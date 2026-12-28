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
  uses: Schema.optional(Schema.String),
  with: Schema.optional(dictionary),
  "working-directory": Schema.optional(Schema.String),
});
const jobSchema = Schema.Struct({
  "continue-on-error": Schema.optional(Schema.Unknown),
  if: mutableOptional(Schema.Union([Schema.String, Schema.Boolean])),
  needs: mutableOptional(
    Schema.Union([Schema.String, Schema.Array(Schema.String)])
  ),
  outputs: Schema.optional(dictionary),
  permissions: Schema.optional(dictionary),
  steps: mutableOptional(Schema.mutable(Schema.Array(stepSchema))),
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
  'node tools/fetch-pinned/src/main.ts install ci-tools --bindir "$RUNNER_TEMP/bin"';
const addToolsToPath = 'echo "$RUNNER_TEMP/bin" >> "$GITHUB_PATH"';
const photosOutput = `\${{ steps.scope.outputs.photos }}`;
const checkQualityName = "Lint (including Console)";
const checkQualityRun = [
  "pids=()",
  'npm run lint & pids+=("$!")',
  'npx oxfmt --check . & pids+=("$!")',
  "status=0",
  `for pid in "\${pids[@]}"; do`,
  '  wait "$pid" || status=$?',
  "done",
  'exit "$status"',
].join("\n");
const checkQualityStep = (workflow: Workflow) =>
  workflow.jobs?.check?.steps?.find((step) => step.name === checkQualityName);
const runsQualityChecks = (step: Step | undefined) =>
  step?.run?.trim() === checkQualityRun &&
  !Object.hasOwn(step, "if") &&
  !Object.hasOwn(step, "continue-on-error");

const tsFixturesJob = "typescript-fixtures";
const knowledgePostgresJob = "knowledge-postgres";
const tsFixturesName = "TypeScript fixture tests";
const tsFixtureRun = "node scripts/ci/lanes.ts typescript-fixtures";
const affectedTsFixtures = "steps.scope.outputs.typescript_fixtures != 'false'";
const scopedTsFixtures = `steps.scope.outputs.workspaces != 'all' && ${affectedTsFixtures}`;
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
          `${tsFixturesJob}: TypeScript fixtures must run ${fixture} with Vitest`
        );
      }
    }
  }
  const words = new Set(commands.flatMap((command) => command.split(/\s+/u)));
  for (const suite of vitestFixtureSuites) {
    if (!words.has(suite)) {
      problems.push(
        `${tsFixturesJob}: TypeScript fixtures must include ${suite}`
      );
    }
  }
  return problems;
};

const fixtureLaneCommands = (job: keyof typeof fixtureLanes) =>
  fixtureLanes[job].flatMap((lane) =>
    lane.commands.map((command) => command.join(" "))
  );
const tsFixtureCommands = fixtureLaneCommands(tsFixturesJob);
const photosFixtureStep = "node scripts/ci/lanes.ts photos-fixtures";
const photosFixtureScope = "steps.scope.outputs.photos != 'false'";
const fixtureToolsScope = `${photosFixtureScope} || (${scopedTsFixtures})`;
const shellFixtureStep = "node scripts/ci/lanes.ts shell-fixtures";
const shellFixtureScope = "steps.scope.outputs.shell_fixtures != 'false'";
const skillsBuild = "npm --prefix tools/skills run build";

const tsFixtureProblems = (step: Step | undefined) => {
  const problems = tsFixtureCommandProblems(tsFixtureCommands);
  if (step?.run !== tsFixtureRun) {
    problems.push(`${tsFixturesName} must run the TypeScript fixture lanes`);
  }
  if (
    step?.env?.CI_FIXTURE_SUITES !==
    `\${{ needs.changes.outputs.fixture_suites }}`
  ) {
    problems.push(`${tsFixturesName} must run the suites selected by changes`);
  }
  if (step && Object.hasOwn(step, "continue-on-error")) {
    problems.push(
      `${tsFixturesJob}: TypeScript fixtures must not set continue-on-error`
    );
  }
  return problems;
};

const fullSuiteScope = "steps.scope.outputs.workspaces == 'all'";
const workspaceOutput = `\${{ steps.scope.outputs.workspaces }}`;
const setupNode = "actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020";
// The repository's Actions allowlist excludes oven-sh/setup-bun, so Bun comes
// from its own npm lockfile.
const installBun = "./scripts/ci/install-bun.sh";
const workspaceScope = "steps.scope.outputs.workspaces != '[]'";
const frozenInstall = "bun install --frozen-lockfile --ignore-scripts";
const installFor = (job: string) =>
  job === "photos-runtime-smoke"
    ? `${frozenInstall} --production --filter ./apps/photos`
    : frozenInstall;
const installsDependencies = /\b(?:bun install|bun ci|npm ci|npm install)\b/u;
const optionalScopes = {
  console: "console",
  [knowledgePostgresJob]: "knowledge_postgres",
  "photos-runtime-smoke": "photos_runtime",
  [tsFixturesJob]: "typescript_fixtures",
  "unit-tests-shard-2": "unit_tests_shard_2",
};
const optionalJobs = Object.keys(optionalScopes);
const changesScopeFlags = [...Object.values(optionalScopes), "fixture_suites"];
const changesScopeCondition = (flag: string) =>
  `needs.changes.outputs.${flag} != 'false'`;
const optionalScopeCondition = (name: string, flag: string) =>
  name === tsFixturesJob
    ? `${changesScopeCondition(flag)} && ${changesScopeCondition(optionalScopes["unit-tests-shard-2"])}`
    : changesScopeCondition(flag);
const coreJobs = ["check", "unit-tests", "validate"];
const pinnedToolJobs = new Set(["validate", tsFixturesJob]);
const validateScopeRun = [
  `${installPinnedTools} &`,
  "tools_pid=$!",
  "status=0",
  "node scripts/ci/ci-workspaces.ts scope || status=$?",
  'wait "$tools_pid" || status=$?',
  addToolsToPath,
  'exit "$status"',
].join("\n");
const fixtureCommands: Readonly<Record<string, readonly string[]>> = {
  [knowledgePostgresJob]: ["npm test -w apps/knowledge"],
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
  ],
  [tsFixturesJob]: [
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
    (jobName === tsFixturesJob ||
      jobName === "shell-fixtures" ||
      jobName === "photos-fixtures") &&
    commands.some((line) => {
      const command = line.trim();
      return (
        command === laneInvocation ||
        (jobName === "photos-fixtures" &&
          command === `${laneInvocation} || status=$?`)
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
  job: string,
  steps: readonly Step[],
  index: number
) => {
  const step = steps[index];
  const bun = steps
    .slice(0, Math.max(0, index))
    .find((candidate) => candidate.run === installBun);
  return (
    step?.run === installFor(job) &&
    !Object.hasOwn(step, "continue-on-error") &&
    !Object.hasOwn(step, "if") &&
    bun !== undefined &&
    !Object.hasOwn(bun, "if") &&
    !Object.hasOwn(bun, "continue-on-error")
  );
};

const installsPinnedTools = (step: Step, condition?: string) => {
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
    installConditionMatches(job, steps, index)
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
    steps.filter((step) => installsDependencies.test(String(step.run)))
      .length !== 1
  ) {
    problems.push(`${job} must use one dependency install for its checks`);
  }
  if (
    pinnedToolJobs.has(job) &&
    installIndex !== -1 &&
    !steps
      .slice(
        installIndex + 1,
        Math.max(0, checkIndex + (job === "validate" ? 1 : 0))
      )
      .some((step) =>
        job === "validate"
          ? step.id === "scope" && step.run?.trim() === validateScopeRun
          : installsPinnedTools(step)
      )
  ) {
    problems.push(
      `${job} must install pinned tools after bun install and before ${check}`
    );
  }
  return { checkIndex, installIndex, problems };
};

const scopedFixtureStep = (step: Step | undefined, condition: string) =>
  step?.if === condition && !Object.hasOwn(step, "continue-on-error");

const typecheckName = "Typecheck (including Console)";
const typecheckRun = [
  "# Restored outputs may be newer than this checkout; still compare input contents.",
  "find apps packages -name node_modules -prune -o -name tsconfig.tsbuildinfo -exec touch -t 200001010000 {} +",
  "node scripts/ci/ci-workspaces.ts typecheck",
].join("\n");
const runsTypecheck = (step: Step | undefined) =>
  step?.run?.trim() === typecheckRun &&
  scopedFixtureStep(step, workspaceScope) &&
  step.env?.CI_WORKSPACES === workspaceOutput;

const typecheckProblems = (job: Job | undefined) => {
  const steps = job?.steps ?? [];
  const { checkIndex, problems } = verifyDependencies(
    "check",
    steps,
    typecheckName,
    (step) => step.name === typecheckName
  );
  if (
    !runsTypecheck(steps[checkIndex]) ||
    Object.hasOwn(job ?? {}, "continue-on-error")
  ) {
    problems.push(
      `${typecheckName} in check must use workspace scope and fail on error`
    );
  }
  return problems;
};

const fixtureDependencyProblems = (
  workflow: Workflow,
  validate: readonly Step[]
) => {
  const script = "run-shell-fixtures.sh";
  const scopeIndex = validate.findIndex((step) => step.id === "scope");
  const { checkIndex: buildIndex, problems } = verifyDependencies(
    "validate",
    validate,
    skillsBuild,
    (step) => step.run === skillsBuild
  );
  const runnerIndex = validate.findIndex(
    (step) => step.run === shellFixtureStep
  );
  if (
    !fixtureLaneCommands("shell-fixtures").includes(`./scripts/${script}`) ||
    !scopedFixtureStep(validate[buildIndex], shellFixtureScope) ||
    !scopedFixtureStep(validate[runnerIndex], shellFixtureScope) ||
    buildIndex <= scopeIndex ||
    runnerIndex <= buildIndex
  ) {
    problems.push(
      "Shell fixtures in validate must run after scoped skills-sync build"
    );
  }
  const tsFixtures = workflow.jobs?.[tsFixturesJob]?.steps ?? [];
  const tsValidation = verifyDependencies(
    tsFixturesJob,
    tsFixtures,
    tsFixturesName,
    (step) => step.name === tsFixturesName
  );
  const smokeJob = "photos-runtime-smoke";
  const smokeCommand = "node deploy/photos/tests/runtime.ts";
  return [
    ...problems,
    ...tsValidation.problems,
    ...tsFixtureProblems(tsFixtures[tsValidation.checkIndex]),
    ...fixtureCommandProblems("shell-fixtures", validate),
    ...verifyDependencies(
      smokeJob,
      workflow.jobs?.[smokeJob]?.steps ?? [],
      smokeCommand,
      (step) => step.run === smokeCommand
    ).problems,
  ];
};

const slopSkipProblems = (workflow: Workflow, verify: Step | undefined) =>
  verify?.env?.VERIFY_TS_SLOP === "false" &&
  !runsQualityChecks(checkQualityStep(workflow))
    ? ["validate may skip anti-slop only while check lints always"]
    : [];

const validateProblems = (workflow: Workflow) => {
  const job = workflow.jobs?.validate;
  const steps = job?.steps ?? [];
  const { checkIndex, problems } = verifyDependencies(
    "validate",
    steps,
    "verify.sh"
  );
  const verify = steps[checkIndex];
  if (verify?.env?.VERIFY_DEPLOYER !== `\${{ steps.scope.outputs.deployer }}`) {
    problems.push("validate must pass the deployer scope to verify.sh");
  }
  if (verify?.env?.VERIFY_HISTORY_SCAN !== "true") {
    problems.push("validate must run the git history secret scan in verify.sh");
  }
  problems.push(...slopSkipProblems(workflow, verify));
  if (
    job?.["continue-on-error"] ||
    steps.some(
      (step) =>
        step.run !== skillsBuild &&
        step.run !== shellFixtureStep &&
        (Object.hasOwn(step, "if") || step["continue-on-error"])
    )
  ) {
    problems.push("validate must run all checks without conditions");
  }
  return [...problems, ...fixtureDependencyProblems(workflow, steps)];
};

const consoleSetupName = "Install Chromium and build Console web assets";
const galleryName = "Console Gallery keyboard and axe";
const consolePerfName = "Console budgets and production smoke";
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
const requiredConsoleStep = (
  step: Step | undefined,
  command: string,
  directory?: string
) =>
  step?.run?.trim() === command &&
  step["working-directory"] === directory &&
  !Object.hasOwn(step, "if") &&
  !Object.hasOwn(step, "continue-on-error");

const galleryGateProblems = (workflow: Workflow) => {
  const browserSteps = workflow.jobs?.console?.steps ?? [];
  const check = workflow.jobs?.check?.steps ?? [];
  const { checkIndex, problems } = verifyDependencies(
    "console",
    browserSteps,
    consoleSetupName,
    (step) => step.name === consoleSetupName
  );
  const setup = browserSteps[checkIndex];
  if (
    !requiredConsoleStep(setup, consoleSetupRun) ||
    browserSteps.filter((step) => step.run?.includes(chromiumInstall))
      .length !== 1
  ) {
    problems.push(
      "console must install headless Chromium once and wait for it and the web build"
    );
  }
  const afterSetup = browserSteps.slice(checkIndex + 1);
  if (
    !requiredConsoleStep(
      afterSetup.find((step) => step.name === galleryName),
      "npx playwright test --config apps/console/e2e/overview/playwright.config.ts apps/console/e2e/overview/data-primitives.spec.ts apps/console/e2e/overview/primitives-a11y.spec.ts"
    ) ||
    check.some((step) => step.name === galleryName)
  ) {
    problems.push(
      `${galleryName} must run after scoped Chromium installation in console, not check`
    );
  }
  if (
    !requiredConsoleStep(
      afterSetup.find((step) => step.name === consolePerfName),
      "npm run perf",
      "apps/console"
    ) ||
    check.some((step) => step.name === consolePerfName)
  ) {
    problems.push(
      "Console production gate must run after scoped Chromium installation in console, not check"
    );
  }
  return problems;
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
  "unit-tests must install pinned tools before Photos and scoped TypeScript fixtures";
const scopedUnitRun = [
  "pids=()",
  ...knowledgeEvalCommands.map((command) => `${command} & pids+=("$!")`),
  'if [[ "$CI_WORKSPACES" != all && "$CI_TYPESCRIPT_FIXTURES" != false ]]; then',
  `  ${tsFixtureRun} & pids+=("$!")`,
  "fi",
  "status=0",
  `${unitTestCommand} || status=$?`,
  "# Workspace tests and Photos fixtures can build into the same directory.",
  'if [[ "$CI_PHOTOS" != false ]]; then',
  `  ${photosFixtureStep} || status=$?`,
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
  CI_VITEST_SHARD: `\${{ ${fullSuiteScope} && '1/2' || '' }}`,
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
    "unit-tests",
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
  if (
    scopeIndex === -1 ||
    !steps
      .slice(Math.max(installIndex, scopeIndex) + 1, Math.max(0, unitIndex))
      .some((step) => installsPinnedTools(step, fixtureToolsScope))
  ) {
    problems.push(unitToolsProblem);
  }
  return [...problems, ...fixtureCommandProblems("photos-fixtures", steps)];
};

const unitGateProblems = (workflow: Workflow) => {
  const problems = scopedUnitProblems(workflow.jobs?.["unit-tests"]);
  const shardStep = workflow.jobs?.["unit-tests-shard-2"]?.steps?.find(
    (step) => step.name === "Unit tests (Vitest shard 2/2)"
  );
  if (
    shardStep?.run !== unitTestCommand ||
    Object.hasOwn(shardStep, "if") ||
    shardStep.env?.CI_WORKSPACES !== "all" ||
    shardStep.env?.CI_VITEST_SHARD !== "2/2"
  ) {
    problems.push(
      "missing required full-suite step: Unit tests (Vitest shard 2/2)"
    );
  }
  return problems;
};

const stageCondition = "needs.changes.outputs.images != '[]'";
const stageSettled =
  "(needs.stage.result == 'success' || needs.stage.result == 'failure')";

const successClause = (name: string) => `needs.${name}.result == 'success'`;
const resultClause = (name: string) =>
  Object.hasOwn(optionalScopes, name)
    ? `(${successClause(name)} || needs.${name}.result == 'skipped')`
    : successClause(name);
const resultTest = (name: string) => {
  const test = `test "\${{ needs.${name}.result }}"`;
  return Object.hasOwn(optionalScopes, name)
    ? `${test} = success || ${test} = skipped`
    : `${test} = success`;
};
const aggregateStep = (jobs: Jobs) =>
  jobs.ci?.steps?.find(
    (step) => step.name === "Require Console and repository checks"
  );
const aggregateGuard = `test "\${{ contains(needs.*.result, 'failure') || contains(needs.*.result, 'cancelled') }}" = false`;
const strictlyRequiredJobs = ["changes", ...coreJobs];
const requiredJobs = [...strictlyRequiredJobs, ...optionalJobs];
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
const imageGateMatches = (clauses: readonly string[]) => {
  const imageClauses = [
    "needs.changes.outputs.images != '[]'",
    "(github.event_name == 'pull_request' || github.ref != 'refs/heads/main')",
  ];
  const expectedClauses = [
    "always()",
    "!cancelled()",
    ...requiredJobs.map(resultClause),
    ...imageClauses,
  ];
  return (
    clauses.length === expectedClauses.length &&
    expectedClauses.every((clause) => clauses.includes(clause))
  );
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
    ...independentJobProblems(jobs),
    ...aggregateProblems(jobs, aggregate, aggregateTests),
  ];
  for (const downstream of ["ci", "build"]) {
    const gate = jobs[downstream];
    const clauses = String(gate?.if).split(/\s+&&\s+/u);
    for (const name of requiredJobs) {
      if (!dependencyList(gate?.needs).includes(name)) {
        problems.push(`${downstream} must depend on ${name}`);
      }
      const requiresResult =
        downstream === "ci"
          ? aggregateTests.includes(resultTest(name))
          : clauses.includes(resultClause(name));
      if (!requiresResult) {
        const skip = Object.hasOwn(optionalScopes, name)
          ? " or be skipped"
          : "";
        problems.push(`${downstream} must require ${name} to succeed${skip}`);
      }
    }
    if (downstream !== "ci" && !imageGateMatches(clauses)) {
      problems.push(
        `${downstream} must explicitly gate image work on scope and dependency results`
      );
    }
  }
  return problems;
};

const publishCommand = "node scripts/ci/publish.ts";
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
    steps.length !== 1 ||
    release?.run !== publishCommand ||
    Object.hasOwn(release, "if") ||
    Object.hasOwn(release, "continue-on-error") ||
    release.env?.IMAGES_JSON !== `\${{ needs.changes.outputs.images }}` ||
    release.env?.RELEASE_SHA !== `\${{ github.event.workflow_run.head_sha }}` ||
    release.env?.GH_TOKEN !== `\${{ github.token }}`
  ) {
    return ["publish must run the staged image release script"];
  }
  return [];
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
const stagedImageProblems = (workflow: Workflow) => {
  const { jobs = {} } = workflow;
  const problems = releaseTriggerProblems(workflow);
  const stage = jobs.stage ?? {};
  if (String(stage.needs) !== "changes" || stage.if !== stageCondition) {
    problems.push("stage must run after scoped image selection");
  }
  for (const job of ["changes", "stage", "publish"]) {
    if (
      checkoutStep(jobs[job])?.with?.ref !==
      `\${{ github.event.workflow_run.head_sha }}`
    ) {
      problems.push(`release ${job} must check out the validated commit`);
    }
  }
  const pushes = (stage.steps ?? []).filter((step) =>
    String(step.uses).startsWith("docker/build-push-action@")
  );
  if (
    pushes.length === 0 ||
    pushes.some(
      (step) =>
        !String(step.with?.outputs)
          .split(",")
          .includes("push-by-digest=true") ||
        Object.hasOwn(step.with ?? {}, "tags") ||
        Object.hasOwn(step.with ?? {}, "push")
    )
  ) {
    problems.push("stage must push by digest without a tag");
  }
  problems.push(...releaseOutsidePublishProblems(jobs));
  if (
    String(jobs.publish?.needs) !== "changes,stage" ||
    jobs.publish?.if !==
      `always() && !cancelled() && needs.changes.result == 'success' && ${stageCondition} && ${stageSettled}`
  ) {
    problems.push("publish must wait for stage");
  }
  problems.push(...publishReleaseProblems(jobs.publish));
  if (jobs.publish?.permissions?.["id-token"] !== "write") {
    problems.push("publish must hold the signing identity");
  }
  return problems;
};

const scopeSelectionProblems = (workflow: Workflow) => {
  const problems = [];
  for (const jobName of ["changes", ...coreJobs]) {
    const job = workflow.jobs?.[jobName];
    if (job?.permissions?.actions !== "read") {
      problems.push(`${jobName} must request actions: read for main scoping`);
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
      jobName === "validate"
        ? validateScopeRun
        : `${runtime} scripts/ci/ci-workspaces.ts scope`;
    if (
      scopeStep?.run?.trim() !== scopeRun ||
      Object.hasOwn(scopeStep, "if") ||
      scopeStep["continue-on-error"] ||
      scopeStep.env?.GH_TOKEN !== `\${{ github.token }}` ||
      scopeStep.env?.PR_BASE !== `\${{ github.event.pull_request.base.sha }}`
    ) {
      problems.push(
        `${jobName} must run workspace selection with GH_TOKEN and PR_BASE`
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
  if (checkout?.["fetch-depth"] !== 0) {
    problems.push("changes must fetch history for the scope comparison");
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
  for (const flag of changesScopeFlags) {
    if (changes?.outputs?.[flag] !== `\${{ steps.scope.outputs.${flag} }}`) {
      problems.push(`changes must export the ${flag} scope output`);
    }
  }
  return problems;
};

const optionalCheckoutPresent = (job: Job | undefined) => {
  const checkout = checkoutStep(job);
  return (
    job?.permissions?.contents === "read" &&
    !Object.hasOwn(job.permissions, "actions") &&
    checkout &&
    !Object.hasOwn(checkout.with ?? {}, "fetch-depth")
  );
};
const optionalStepProblems = (jobName: string, steps: readonly Step[]) => {
  const problems = [];
  for (const step of steps) {
    if (Object.hasOwn(step, "if")) {
      problems.push(
        `${jobName}: ${step.name ?? step.run ?? step.uses} must use job-level scope`
      );
    }
    if (
      step.id === "scope" ||
      String(step.run).includes("scripts/ci/ci-workspaces.ts scope")
    ) {
      problems.push(`${jobName} must reuse scope from changes`);
    }
    if (Object.hasOwn(step, "continue-on-error")) {
      problems.push(`${jobName} steps must not set continue-on-error`);
    }
  }
  return [...problems, ...fixtureCommandProblems(jobName, steps)];
};

const optionalJobProblems = (workflow: Workflow) => {
  const problems = [];
  for (const [jobName, flag] of Object.entries(optionalScopes)) {
    const job = workflow.jobs?.[jobName];
    const condition = optionalScopeCondition(jobName, flag);
    if (!Array.isArray(job?.needs) || String(job.needs) !== "changes") {
      problems.push(`${jobName} must depend only on changes`);
    }
    if (job?.if !== condition) {
      problems.push(`${jobName} must use ${condition} at job level`);
    }
    if (job && Object.hasOwn(job, "continue-on-error")) {
      problems.push(`${jobName} must not set continue-on-error`);
    }
    if (!optionalCheckoutPresent(job)) {
      problems.push(`${jobName} must use shallow checkout with contents: read`);
    }
    problems.push(...optionalStepProblems(jobName, job?.steps ?? []));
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
    ...optionalJobProblems(workflow),
  ];
  for (const jobName of [
    "check",
    "unit-tests",
    "console",
    "unit-tests-shard-2",
    knowledgePostgresJob,
  ]) {
    const steps = workflow.jobs?.[jobName]?.steps ?? [];
    if (
      !steps.some(
        (step) => step.uses === setupNode && step.with?.["node-version"] === 24
      ) ||
      !steps.some((_, index) => installConditionMatches(jobName, steps, index))
    ) {
      problems.push(`${jobName} must set up Node 24 and install dependencies`);
    }
  }
  const saveTs = workflow.jobs?.check?.steps?.find(
    (step) => step.name === "Save TypeScript build info"
  );
  if (!String(saveTs?.if).includes("steps.scope.outputs.workspaces != '[]'")) {
    problems.push(
      "Save TypeScript build info must skip when no workspaces are scoped"
    );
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

// CI's `validate` leaves the anti-slop gate to `check`, which runs this script.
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
): string[] => {
  const problems = [];
  const quality = checkQualityStep(workflow);
  if (!quality) {
    problems.push(`missing required step: ${checkQualityName}`);
  } else if (!runsQualityChecks(quality)) {
    problems.push(
      "check must run lint, format and both retrieval evals and fail on any error"
    );
  }
  if (["stage", "publish"].some((name) => workflow.jobs?.[name])) {
    problems.push("ci must not allocate a runner for image release");
  }
  const quality = checkQualityStep(workflow);
  if (!quality) {
    problems.push(`missing required step: ${checkQualityName}`);
  } else if (!runsQualityChecks(quality)) {
    problems.push("check must run lint and format and fail on any error");
  }
  problems.push(
    ...scopedJobProblems(workflow, scopeInputsFor(workspaces)),
    ...typecheckProblems(workflow.jobs?.check),
    ...unitGateProblems(workflow),
    ...gateProblems(workflow),
    ...galleryGateProblems(workflow),
    ...releaseOutsidePublishProblems(workflow.jobs ?? {}),
    ...validateProblems(workflow)
  );
  return problems;
};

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
  const job = jobOf(copy, "unit-tests");
  job.steps = (job.steps ?? []).filter((step) => step.name !== unitStepName);
  return copy;
};

const missingUnitDependencyFixture = (workflow: Workflow) => {
  const copy = structuredClone(workflow);
  jobOf(copy, "build").needs = depsOf(copy, "build").filter(
    (job) => job !== "unit-tests"
  );
  return copy;
};

const lateInstallFixture = (workflow: Workflow) => {
  const copy = structuredClone(workflow);
  const steps = stepsOf(copy, "validate");
  const [install] = steps.splice(
    steps.findIndex((step) => step.run === frozenInstall),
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
  jobOf(copy, "validate").steps = stepsOf(copy, "validate").filter(
    (step) => !String(step.uses).startsWith("actions/setup-node@")
  );
  return copy;
};

const missingTypeScriptFixtures = (workflow: Workflow) => {
  const copy = structuredClone(workflow);
  jobOf(copy, tsFixturesJob).steps = stepsOf(copy, tsFixturesJob).filter(
    (step) => step.name !== tsFixturesName
  );
  return copy;
};

const changedTypeScriptFixtures = (
  workflow: Workflow,
  change: (step: Step) => Step
) => {
  const copy = structuredClone(workflow);
  jobOf(copy, tsFixturesJob).steps = stepsOf(copy, tsFixturesJob).map((step) =>
    step.name === tsFixturesName ? change(step) : step
  );
  return copy;
};

const missingKnowledgeSuccessRequirementFixture = (workflow: Workflow) => {
  const copy = structuredClone(workflow);
  jobOf(copy, "build").if = String(jobOf(copy, "build").if).replace(
    ` && ${resultClause(knowledgePostgresJob)}`,
    ""
  );
  return copy;
};

const missingGalleryAxeFixture = (workflow: Workflow) => {
  const copy = structuredClone(workflow);
  const gallery = jobOf(copy, "console");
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
  [null, fullScope],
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
  [["renovate.json"], { workspaces: ["tools/fetch-pinned"] }],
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

const verifyEnvFixtures = (workflow: Workflow) =>
  (
    [
      ["VERIFY_DEPLOYER", "validate must pass the deployer scope"],
      ["VERIFY_HISTORY_SCAN", "validate must run the git history secret scan"],
    ] as const
  ).map(([name, expected]): [Workflow, string] => {
    const copy = structuredClone(workflow);
    const verify = stepOf(
      copy,
      "validate",
      (step) => step.run === "./scripts/verify.sh"
    );
    delete verify.env?.[name];
    return [copy, expected];
  });

const unlintedSlopFixtures = (workflow: Workflow) =>
  (["if", "continue-on-error"] as const).map((field): [Workflow, string] => {
    const copy = structuredClone(workflow);
    stepOf(copy, "check", (step) => step.name === "Lint (including Console)")[
      field
    ] = true;
    const verify = stepOf(
      copy,
      "validate",
      (step) => step.run === "./scripts/verify.sh"
    );
    verify.env = { ...verify.env, VERIFY_TS_SLOP: "false" };
    return [copy, "validate may skip anti-slop only while check lints always"];
  });

const scopedFixtureStepFixtures = (workflow: Workflow) => {
  const fixtures: [Workflow, string][] = [];
  for (const [command, message] of [
    [
      skillsBuild,
      "Shell fixtures in validate must run after scoped skills-sync build",
    ],
    [
      shellFixtureStep,
      "Shell fixtures in validate must run after scoped skills-sync build",
    ],
  ] as const) {
    for (const field of ["if", "continue-on-error"] as const) {
      const copy = structuredClone(workflow);
      const step = stepOf(
        copy,
        "validate",
        (candidate) => candidate.run === command
      );
      step[field] = field === "if" ? "false" : true;
      fixtures.push([copy, message]);
    }
  }
  for (const field of ["if", "continue-on-error"] as const) {
    const copy = structuredClone(workflow);
    const step = stepOf(
      copy,
      "check",
      (candidate) => candidate.name === typecheckName
    );
    step[field] =
      field === "if" ? `${workspaceScope} || ${photosFixtureScope}` : true;
    fixtures.push([
      copy,
      `${typecheckName} in check must use workspace scope and fail on error`,
    ]);
  }
  return fixtures;
};

const parallelStepFixtures = (workflow: Workflow): [Workflow, string][] =>
  (
    [
      [
        "console",
        consoleSetupName,
        'wait "$build_pid" || status=$?',
        'wait "$build_pid" || true',
        "console must install headless Chromium once",
      ],
      [
        "console",
        consoleSetupName,
        chromiumInstall,
        "npx playwright install --no-shell chromium",
        "console must install headless Chromium once",
      ],
      [
        "unit-tests",
        unitStepName,
        'wait "$pid" || status=$?',
        'wait "$pid" || true',
        unitStepProblem,
      ],
      [
        "unit-tests",
        unitStepName,
        `${unitTestCommand} || status=$?`,
        `${unitTestCommand} & pids+=("$!")`,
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
      "unit-tests",
      (candidate) => candidate.name === unitStepName
    );
    step.run = String(step.run).replace(command, replacement);
    return [copy, unitStepProblem];
  });

const checkWorkflowFixtures = (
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
  const fixtures: [Workflow, string][] = [
    [missingUnitFixture(workflow), "Unit tests (including Console)"],
    [missingUnitDependencyFixture(workflow), "build must depend on unit-tests"],
    [lateInstallFixture(workflow), "install dependencies before verify.sh"],
    [missingNodeFixture(workflow), "set up pinned Node 24"],
    [
      missingTypeScriptFixtures(workflow),
      `${tsFixturesJob} must install dependencies before ${tsFixturesName}`,
    ],
    [
      changedTypeScriptFixtures(workflow, (step) => ({ ...step, if: false })),
      "TypeScript fixture tests must use",
    ],
    [
      changedTypeScriptFixtures(workflow, (step) => ({
        ...step,
        "continue-on-error": true,
      })),
      "TypeScript fixtures must not set continue-on-error",
    ],
    [
      changedTypeScriptFixtures(workflow, (step) => ({
        ...step,
        run: "true",
      })),
      "TypeScript fixture tests must run the TypeScript fixture lanes",
    ],
    [
      changedTypeScriptFixtures(workflow, (step) => ({ ...step, env: {} })),
      "TypeScript fixture tests must run the suites selected by changes",
    ],
    [
      missingKnowledgeSuccessRequirementFixture(workflow),
      "build must require knowledge-postgres to succeed",
    ],
    [missingGalleryAxeFixture(workflow), "Console Gallery keyboard and axe"],
    ...parallelStepFixtures(workflow),
    ...verifyEnvFixtures(workflow),
    ...validationFixtures(workflow),
  ];
  const earlyPhotos = structuredClone(workflow);
  const validationSteps = stepsOf(earlyPhotos, "validate");
  const photosIndex = validationSteps.findIndex(
    (step) => step.name === photosFixtureName
  );
  validationSteps.unshift(...validationSteps.splice(photosIndex, 1));
  fixtures.push([
    earlyPhotos,
    "validate must run scoped Photos fixtures after parallel checks",
  ]);
  const missingScopedFixtures = structuredClone(workflow);
  const scopedUnit = stepOf(
    missingScopedFixtures,
    "unit-tests",
    (step) => step.name === unitStepName
  );
  scopedUnit.if = workspaceScope;
  fixtures.push([missingScopedFixtures, "Unit tests (including Console)"]);
  const unpinnedScopedFixtures = structuredClone(workflow);
  stepOf(
    unpinnedScopedFixtures,
    "unit-tests",
    (step) => step.if === fixtureToolsScope
  ).if = false;
  fixtures.push([unpinnedScopedFixtures, unitToolsProblem]);
  const serializedTsFixtures = structuredClone(workflow);
  jobOf(serializedTsFixtures, tsFixturesJob).needs = ["unit-tests"];
  fixtures.push([
    serializedTsFixtures,
    `${tsFixturesJob} must depend only on changes`,
  ]);
  const standaloneOnScoped = structuredClone(workflow);
  jobOf(standaloneOnScoped, tsFixturesJob).if = changesScopeCondition(
    optionalScopes[tsFixturesJob]
  );
  fixtures.push([
    standaloneOnScoped,
    `${tsFixturesJob} must use ${optionalScopeCondition(tsFixturesJob, optionalScopes[tsFixturesJob])}`,
  ]);
  const uncheckedQualityFailure = structuredClone(workflow);
  const checkQuality = needed(
    checkQualityStep(uncheckedQualityFailure),
    "quality checks"
  );
  checkQuality.run = String(checkQuality.run).replace(
    'exit "$status"',
    "exit 0"
  );
  fixtures.push([
    uncheckedQualityFailure,
    "check must run lint and format and fail on any error",
  ]);
  const fullSmokeInstall = structuredClone(workflow);
  stepOf(
    fullSmokeInstall,
    "photos-runtime-smoke",
    (step) => step.run === installFor("photos-runtime-smoke")
  ).run = frozenInstall;
  fixtures.push([
    fullSmokeInstall,
    "photos-runtime-smoke must install dependencies before node deploy/photos/tests/runtime.ts",
  ]);
  const earlyPhotosRunner = structuredClone(workflow);
  const photosSteps = stepsOf(earlyPhotosRunner, "unit-tests");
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
    ...scopedFixtureStepFixtures(workflow),
    [mainAggregator, "ci must run only for PRs"]
  );
  const install = (steps: Step[]) =>
    needed(
      steps.find((step) => step.run === frozenInstall),
      "fixture install"
    );
  const bun = (steps: Step[]) =>
    steps.findIndex((step) => step.run === installBun);
  const installChanges: readonly ((steps: Step[]) => unknown)[] = [
    (steps) => (install(steps).if = "false"),
    (steps) => (install(steps).run = "bun install"),
    (steps) => steps.splice(bun(steps), 1),
    (steps) => steps.push(...steps.splice(bun(steps), 1)),
    (steps) => (steps[bun(steps)] = { run: "npm install --global bun" }),
  ];
  for (const change of installChanges) {
    const copy = structuredClone(workflow);
    change(stepsOf(copy, "validate"));
    fixtures.push([
      copy,
      "validate must install dependencies before verify.sh",
    ]);
  }
  const earlyPinnedTools = structuredClone(workflow);
  const validateSteps = stepsOf(earlyPinnedTools, "validate");
  const pinnedIndex = validateSteps.findIndex((step) =>
    String(step.run).includes(installPinnedTools)
  );
  validateSteps.unshift(...validateSteps.splice(pinnedIndex, 1));
  fixtures.push([
    earlyPinnedTools,
    "validate must install pinned tools after bun install and before verify.sh",
  ]);
  for (const field of ["if", "continue-on-error"] as const) {
    const copy = structuredClone(workflow);
    const verify = stepOf(
      copy,
      "validate",
      (step) => step.name === validationName
    );
    verify[field] = field === "if" ? "false" : true;
    fixtures.push([copy, "validate must run all checks without conditions"]);
  }
  for (const name of strictlyRequiredJobs) {
    const missing = structuredClone(workflow);
    jobOf(missing, "ci").needs = depsOf(missing, "ci").filter(
      (job) => job !== name
    );
    fixtures.push([missing, `ci must depend on ${name}`]);
    const serialized = structuredClone(workflow);
    jobOf(serialized, name).needs = ["console"];
    fixtures.push([serialized, `${name} must start independently`]);
  }
  for (const flag of [
    "unit_tests_shard_2",
    "typescript_fixtures",
    "fixture_suites",
  ]) {
    const missingScopeOutput = structuredClone(workflow);
    const { outputs } = jobOf(missingScopeOutput, "changes");
    delete outputs?.[flag];
    fixtures.push([
      missingScopeOutput,
      `changes must export the ${flag} scope output`,
    ]);
  }
  const missingScopeManifest = structuredClone(workflow);
  const sparse = needed(
    checkoutStep(jobOf(missingScopeManifest, "changes"))?.with,
    "checkout"
  );
  sparse["fetch-depth"] = 1;
  fixtures.push([
    missingScopeManifest,
    "changes must fetch history for the scope comparison",
  ]);
  const stagePush = (copy: Workflow) =>
    needed(
      stepOf(copy, "stage", (step) => step.id === "push").with,
      "stage push"
    );
  const stageChanges: readonly [(copy: Workflow) => unknown, string][] = [
    [
      (copy) => (jobOf(copy, "stage").needs = ["changes", "check"]),
      "stage must run",
    ],
    [(copy) => (jobOf(copy, "stage").if = "always()"), "stage must run"],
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
        (needed(jobOf(copy, "stage").permissions, "stage permissions")[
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
    [missingUnitDependencyFixture(workflow), "build must depend on unit-tests"],
    [lateInstallFixture(workflow), "install dependencies before verify.sh"],
    [missingNodeFixture(workflow), "set up pinned Node 24"],
    [
      missingTypeScriptFixtures(workflow),
      `${tsFixturesJob} must install dependencies before ${tsFixturesName}`,
    ],
    [
      changedTypeScriptFixtures(workflow, (step) => ({ ...step, if: false })),
      "TypeScript fixture tests must use",
    ],
    [
      changedTypeScriptFixtures(workflow, (step) => ({
        ...step,
        "continue-on-error": true,
      })),
      "TypeScript fixtures must not set continue-on-error",
    ],
    [
      changedTypeScriptFixtures(workflow, (step) => ({
        ...step,
        run: "true",
      })),
      "TypeScript fixture tests must run the TypeScript fixture lanes",
    ],
    [
      changedTypeScriptFixtures(workflow, (step) => ({ ...step, env: {} })),
      "TypeScript fixture tests must run the suites selected by changes",
    ],
    [
      missingKnowledgeSuccessRequirementFixture(workflow),
      "build must require knowledge-postgres to succeed",
    ],
    [missingGalleryAxeFixture(workflow), "Console Gallery keyboard and axe"],
    ...parallelStepFixtures(workflow),
    ...verifyEnvFixtures(workflow),
    ...unlintedSlopFixtures(workflow),
  ];
  const missingScopedFixtures = structuredClone(workflow);
  const scopedUnit = stepOf(
    missingScopedFixtures,
    "unit-tests",
    (step) => step.name === "Unit tests (including Console)"
  );
  scopedUnit.if = workspaceScope;
  fixtures.push([missingScopedFixtures, "Unit tests (including Console)"]);
  const unpinnedScopedFixtures = structuredClone(workflow);
  stepOf(
    unpinnedScopedFixtures,
    "unit-tests",
    (step) => step.if === scopedTsFixtures
  ).if = false;
  fixtures.push([
    unpinnedScopedFixtures,
    "unit-tests must install pinned tools before scoped TypeScript fixtures",
  ]);
  const serializedTsFixtures = structuredClone(workflow);
  jobOf(serializedTsFixtures, tsFixturesJob).needs = ["unit-tests"];
  fixtures.push([
    serializedTsFixtures,
    `${tsFixturesJob} must depend only on changes`,
  ]);
  const standaloneOnScoped = structuredClone(workflow);
  jobOf(standaloneOnScoped, tsFixturesJob).if = changesScopeCondition(
    optionalScopes[tsFixturesJob]
  );
  fixtures.push([
    standaloneOnScoped,
    `${tsFixturesJob} must use ${optionalScopeCondition(tsFixturesJob, optionalScopes[tsFixturesJob])}`,
  ]);
  const uncheckedQualityFailure = structuredClone(workflow);
  const checkQuality = needed(
    checkQualityStep(uncheckedQualityFailure),
    "quality checks"
  );
  checkQuality.run = String(checkQuality.run).replace(
    'exit "$status"',
    "exit 0"
  );
  fixtures.push([
    uncheckedQualityFailure,
    "check must run lint, format and both retrieval evals and fail on any error",
  ]);
  for (const [name, flag] of Object.entries(optionalScopes)) {
    const condition = optionalScopeCondition(name, flag);
    const unscoped = structuredClone(workflow);
    delete jobOf(unscoped, name).if;
    fixtures.push([unscoped, `${name} must use ${condition}`]);
    const independent = structuredClone(workflow);
    delete jobOf(independent, name).needs;
    fixtures.push([independent, `${name} must depend only on changes`]);
    for (const downstream of ["ci", "build"]) {
      const missing = structuredClone(workflow);
      jobOf(missing, downstream).needs = depsOf(missing, downstream).filter(
        (dependency) => dependency !== name
      );
      fixtures.push([missing, `${downstream} must depend on ${name}`]);
      for (const keptResult of [0, 1]) {
        const rejectedResult = structuredClone(workflow);
        if (downstream === "ci") {
          const step = needed(
            aggregateStep(rejectedResult.jobs ?? {}),
            "ci aggregate"
          );
          const test = resultTest(name);
          step.run = String(step.run).replace(
            test,
            needed(test.split(" || ")[keptResult], "aggregate result")
          );
        } else {
          const gate = jobOf(rejectedResult, downstream);
          const clause = resultClause(name);
          gate.if = String(gate.if).replace(
            clause,
            needed(clause.slice(1, -1).split(" || ")[keptResult], "job result")
          );
        }
        fixtures.push([
          rejectedResult,
          `${downstream} must require ${name} to succeed or be skipped`,
        ]);
      }
    }
  }
  const fullSmokeInstall = structuredClone(workflow);
  stepOf(
    fullSmokeInstall,
    "photos-runtime-smoke",
    (step) => step.run === installFor("photos-runtime-smoke")
  ).run = frozenInstall;
  fixtures.push([
    fullSmokeInstall,
    "photos-runtime-smoke must install dependencies before node deploy/photos/tests/runtime.ts",
  ]);
  const missingPhotosRunner = structuredClone(workflow);
  stepOf(
    missingPhotosRunner,
    "check",
    (step) => step.name === typecheckName
  ).run = "npm test -w apps/photos";
  fixtures.push([
    missingPhotosRunner,
    "Photos fixtures in check must use their respective scope and fail on error",
  ]);
  const earlyPhotosRunner = structuredClone(workflow);
  const photosSteps = stepsOf(earlyPhotosRunner, "check");
  const photosRunnerIndex = photosSteps.findIndex(
    (step) => step.name === typecheckName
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
    [
      earlyPhotosRunner,
      `check must install scoped pinned tools after bun install and before ${photosFixtureStep}`,
    ],
    ...scopedFixtureStepFixtures(workflow),
    [mainAggregator, "ci must run only for PRs"]
  );
  const install = (steps: Step[]) =>
    needed(
      steps.find((step) => step.run === frozenInstall),
      "fixture install"
    );
  const bun = (steps: Step[]) =>
    steps.findIndex((step) => step.run === installBun);
  const installChanges: readonly ((steps: Step[]) => unknown)[] = [
    (steps) => (install(steps).if = "false"),
    (steps) => (install(steps).run = "bun install"),
    (steps) => steps.splice(bun(steps), 1),
    (steps) => steps.push(...steps.splice(bun(steps), 1)),
    (steps) => (steps[bun(steps)] = { run: "npm install --global bun" }),
  ];
  for (const change of installChanges) {
    const copy = structuredClone(workflow);
    change(stepsOf(copy, "validate"));
    fixtures.push([
      copy,
      "validate must install dependencies before verify.sh",
    ]);
  }
  const earlyPinnedTools = structuredClone(workflow);
  const validateSteps = stepsOf(earlyPinnedTools, "validate");
  const pinnedIndex = validateSteps.findIndex((step) =>
    String(step.run).includes(installPinnedTools)
  );
  validateSteps.unshift(...validateSteps.splice(pinnedIndex, 1));
  fixtures.push([
    earlyPinnedTools,
    "validate must install pinned tools after bun install and before verify.sh",
  ]);
  for (const field of ["if", "continue-on-error"] as const) {
    const copy = structuredClone(workflow);
    const verify = stepOf(
      copy,
      "validate",
      (step) => step.run === "./scripts/verify.sh"
    );
    verify[field] = field === "if" ? "false" : true;
    fixtures.push([copy, "validate must run all checks without conditions"]);
  }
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
  for (const flag of [
    "unit_tests_shard_2",
    "typescript_fixtures",
    "fixture_suites",
  ]) {
    const missingScopeOutput = structuredClone(workflow);
    delete jobOf(missingScopeOutput, "changes").outputs?.[flag];
    fixtures.push([
      missingScopeOutput,
      `changes must export the ${flag} scope output`,
    ]);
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
