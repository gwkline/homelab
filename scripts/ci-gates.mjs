#!/usr/bin/env node
// Keep the single required CI check tied to the Console and fixture gates it promises.
import { deepStrictEqual } from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import nodePath from "node:path";

import YAML from "yaml";

import {
  homeRenderBases,
  resolveBaseCommit,
  scopeForPaths,
} from "./ci-workspaces.mjs";

const required = new Map([
  ["Lint (including Console)", "npm run lint"],
  ["Format check", "oxfmt --check ."],
  ["Typecheck (including Console)", "node scripts/ci-workspaces.mjs typecheck"],
]);

const tsFixturesJob = "typescript-fixtures";
const knowledgePostgresJob = "knowledge-postgres";
const tsFixturesName = "TypeScript fixture tests";
const workerJobFixture = "apps/factory/orchestrator/tests/worker-job.test.ts";
const workerJobRunner =
  "node_modules/.bin/vitest run --project factory-orchestrator";
const nodeFixtureFiles = [
  "apps/factory/worker/tests/brief-validation.test.ts",
  "apps/factory/worker/tests/entrypoint.test.ts",
];
const vitestFixtureSuites = [
  "deploy/image-policy",
  "deploy/policies",
  "deploy/tailscale",
  "deploy/work-t3code",
  "tools/new-job",
  "tools/t3code",
  "tools/workspace",
];

const tsFixtureProblems = (step) => {
  if (!step) {
    return [];
  }
  const problems = [];
  if (Object.hasOwn(step, "continue-on-error")) {
    problems.push(
      `${tsFixturesJob}: TypeScript fixtures must not set continue-on-error`
    );
  }
  const run = String(step.run);
  if (
    !run.split("\n").some((line) => {
      const command = line.trim();
      return (
        command.startsWith(`${workerJobRunner} `) &&
        command.split(/\s+/u).includes(workerJobFixture)
      );
    })
  ) {
    problems.push(
      `${tsFixturesJob}: TypeScript fixtures must run ${workerJobFixture} with Vitest`
    );
  }
  const nodeArgs = new Set(
    run.split("\n").flatMap((line) => {
      const [command, flag, ...args] = line.trim().split(/\s+/u);
      return command === "node" && flag === "--test" ? args : [];
    })
  );
  for (const fixture of nodeFixtureFiles) {
    if (!nodeArgs.has(fixture)) {
      problems.push(
        `${tsFixturesJob}: TypeScript fixtures must run node --test ${fixture}`
      );
    }
  }
  const words = new Set(run.split(/[\s;]+/u));
  for (const suite of vitestFixtureSuites) {
    if (!words.has(suite)) {
      problems.push(
        `${tsFixturesJob}: TypeScript fixtures must include ${suite}`
      );
    }
  }
  return problems;
};

const fullSuiteScope = "steps.scope.outputs.workspaces == 'all'";
const workspaceOutput = `\${{ steps.scope.outputs.workspaces }}`;
const setupNode = "actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020";
const cacheAction = "actions/cache@0057852bfaa89a56745cba8c7296529d2fc39830";
const cacheId = "node-modules-cache";
const cacheMiss = "steps.node-modules-cache.outputs.cache-hit != 'true'";
const workspaceScope = "steps.scope.outputs.workspaces != '[]'";
const npmInstall = "npm ci --no-audit --no-fund";
const fixtureInstall = "npm ci --ignore-scripts --no-audit --no-fund";
const fixtureInstallFor = (job) => {
  if (job === "photos-runtime-smoke") {
    return "npm ci --workspace apps/photos --omit=dev --ignore-scripts --no-audit --no-fund";
  }
  return [
    "check",
    "unit-tests",
    "unit-tests-shard-2",
    "console-gallery",
    "console-perf",
    knowledgePostgresJob,
  ].includes(job)
    ? npmInstall
    : fixtureInstall;
};
const optionalScopes = {
  "console-gallery": "console",
  "console-perf": "console",
  [knowledgePostgresJob]: "knowledge_postgres",
  "photos-fixtures": "photos",
  "photos-runtime-smoke": "photos_runtime",
  "shell-fixtures": "shell_fixtures",
  [tsFixturesJob]: "typescript_fixtures",
  "unit-tests-shard-2": "unit_tests_shard_2",
};
const optionalJobs = Object.keys(optionalScopes);
const coreJobs = ["check", "unit-tests", "validate"];
const fixtureCommands = {
  [knowledgePostgresJob]: ["npm test -w apps/knowledge"],
  "photos-fixtures": [
    "./scripts/install-ci-tools.sh",
    "node --test deploy/photos/tests/link-policy.test.ts",
    "node_modules/.bin/vitest run --root deploy/photos --exclude '**/link-policy.test.ts'",
  ],
  "shell-fixtures": [
    "npm --prefix tools/skills run build",
    "npm --prefix tools/skills run typecheck",
    "npm --prefix tools/skills test",
  ],
  [tsFixturesJob]: [
    "./scripts/install-ci-tools.sh",
    "npx effect-tsgo tsc -p deploy/work-t3code/src",
    "npx effect-tsgo tsc -p deploy/t3code-desktop/node-profiles",
    "npx vitest run --root deploy/work-t3code",
    "npx vitest run --root deploy/t3code-desktop/node-profiles",
    "node --test deploy/eso/tests/render.test.mjs deploy/work-t3code-desktop/tests/render.test.mjs",
    "npm --prefix tools/ghcr-retention test",
    "npm --prefix tools/postgres-ops test",
  ],
};

const hasWorkspaceScope = (step) =>
  step?.if === workspaceScope && step.env?.CI_WORKSPACES === workspaceOutput;

const cacheMatchesInstall = (cache, scope, profile) => {
  const key = `node-modules-\${{ runner.os }}-\${{ runner.arch }}-\${{ steps.setup-node.outputs.node-version }}-${profile}-\${{ hashFiles('package-lock.json', 'package.json', 'packages/*/package.json', 'apps/*/package.json') }}`;
  return (
    cache?.uses === cacheAction &&
    cache.if === scope &&
    !Object.hasOwn(cache, "continue-on-error") &&
    String(cache.with?.path).trim() ===
      "node_modules\npackages/*/node_modules\napps/*/node_modules\ntools/*/node_modules" &&
    cache.with.key === key &&
    !Object.hasOwn(cache.with, "restore-keys")
  );
};

const isCacheMissInstall = (job, steps, index) => {
  const install = steps[index];
  const scope = job === "unit-tests" ? workspaceScope : undefined;
  const installCondition = scope ? `${scope} && ${cacheMiss}` : cacheMiss;
  if (
    job === "photos-runtime-smoke" ||
    install.run !== fixtureInstallFor(job) ||
    install.if !== installCondition
  ) {
    return false;
  }
  const cacheIndex = steps.findIndex((step) => step.id === cacheId);
  const node = steps[cacheIndex - 1];
  const profile = install.run === npmInstall ? "full" : "ignore-scripts";
  return (
    cacheIndex > 0 &&
    cacheIndex < index &&
    node?.uses === setupNode &&
    node.id === "setup-node" &&
    node.if === scope &&
    node.with?.["node-version"] === 24 &&
    !Object.hasOwn(node.with, "cache") &&
    !Object.hasOwn(node, "continue-on-error") &&
    cacheMatchesInstall(steps[cacheIndex], scope, profile)
  );
};

const installConditionMatches = (job, steps, index) => {
  const step = steps[index];
  return (
    step.run === fixtureInstallFor(job) &&
    !Object.hasOwn(step, "continue-on-error") &&
    ((job === "unit-tests"
      ? step.if === workspaceScope
      : !Object.hasOwn(step, "if")) ||
      isCacheMissInstall(job, steps, index))
  );
};

const verifyDependencies = (
  job,
  steps,
  check,
  matchesCheck = (step) => step.run === `./scripts/${check}`
) => {
  const problems = [];
  const checkIndex = steps.findIndex(matchesCheck);
  const installIndex = steps.findIndex((_, index) =>
    installConditionMatches(job, steps, index)
  );
  const nodeIndex = steps.findIndex(
    (step) => step.uses === setupNode && !Object.hasOwn(step, "if")
  );
  if (nodeIndex === -1 || steps[nodeIndex]?.with?.["node-version"] !== 24) {
    problems.push(`${job} must set up pinned Node 24`);
  }
  if (installIndex === -1 || checkIndex <= installIndex) {
    problems.push(`${job} must install dependencies before ${check}`);
  }
  if (nodeIndex === -1 || nodeIndex >= installIndex) {
    problems.push(`${job} must set up Node before installing dependencies`);
  }
  if (
    steps.filter((step) => String(step.run).includes("npm ci")).length !== 1
  ) {
    problems.push(`${job} must use one npm install for its checks`);
  }
  return { checkIndex, problems };
};

const fixtureDependencyProblems = (workflow, validate) => {
  const fixtures = workflow.jobs?.["shell-fixtures"]?.steps ?? [];
  const script = "run-shell-fixtures.sh";
  const { checkIndex, problems } = verifyDependencies(
    "shell-fixtures",
    fixtures,
    script,
    (step) =>
      String(step.run)
        .split("\n")
        .some((line) => line.trim() === `./scripts/${script}`)
  );
  if (
    !fixtures
      .slice(0, Math.max(0, checkIndex))
      .some(
        (step) =>
          !Object.hasOwn(step, "if") &&
          String(step.run).includes("./scripts/install-ci-tools.sh")
      ) ||
    validate.some((step) => String(step.run).includes(`./scripts/${script}`))
  ) {
    problems.push(
      "Shell fixture tests must run with pinned tools outside validate"
    );
  }
  const tsFixtures = workflow.jobs?.[tsFixturesJob]?.steps ?? [];
  const tsValidation = verifyDependencies(
    tsFixturesJob,
    tsFixtures,
    tsFixturesName,
    (step) => step.name === tsFixturesName
  );
  for (const [name, command] of [
    ["photos-fixtures", "npm test -w apps/photos"],
    ["photos-runtime-smoke", "node deploy/photos/tests/runtime.ts"],
  ]) {
    problems.push(
      ...verifyDependencies(
        name,
        workflow.jobs?.[name]?.steps ?? [],
        command,
        (step) => step.run === command
      ).problems
    );
  }
  return [
    ...problems,
    ...tsValidation.problems,
    ...tsFixtureProblems(tsFixtures[tsValidation.checkIndex]),
  ];
};

const validateProblems = (workflow) => {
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
  if (
    job?.["continue-on-error"] ||
    steps.some(
      (step, index) =>
        (Object.hasOwn(step, "if") &&
          !isCacheMissInstall("validate", steps, index)) ||
        step["continue-on-error"]
    )
  ) {
    problems.push("validate must run all checks without conditions");
  }
  return [...problems, ...fixtureDependencyProblems(workflow, steps)];
};

const browserGatePresent = (steps, install, name, command, condition) => {
  const browserIndex = steps.findIndex(
    (step) => step.run === install && step.if === condition
  );
  return (
    browserIndex !== -1 &&
    steps
      .slice(browserIndex + 1)
      .some(
        (step) =>
          step.name === name &&
          step.if === condition &&
          String(step.run).includes(command)
      )
  );
};

const galleryGateProblems = (workflow) => {
  const problems = [];
  const galleryName = "Console Gallery keyboard and axe";
  const perfName = "Console production build, budgets, and production smoke";
  const gallery = workflow.jobs?.["console-gallery"]?.steps ?? [];
  const perf = workflow.jobs?.["console-perf"]?.steps ?? [];
  const check = workflow.jobs?.check?.steps ?? [];
  if (
    !browserGatePresent(
      gallery,
      "npx playwright install --only-shell chromium",
      galleryName,
      "npx playwright test --config apps/console/e2e/overview/playwright.config.ts apps/console/e2e/overview/data-primitives.spec.ts apps/console/e2e/overview/primitives-a11y.spec.ts"
    ) ||
    check.some((step) => step.name === galleryName)
  ) {
    problems.push(
      `${galleryName} must run after scoped Chromium installation in console-gallery, not check`
    );
  }
  if (
    !browserGatePresent(
      perf,
      "npx playwright install --only-shell chromium",
      perfName,
      "vite build && npm run perf"
    ) ||
    check.some((step) => step.name === perfName)
  ) {
    problems.push(
      "Console production gate must run after scoped Chromium installation in console-perf, not check"
    );
  }
  return problems;
};

const kindJobs = [
  "console-runtime-e2e",
  "console-e2e",
  "manifest-smoke",
  "bootstrap-iac",
];

const runtimeGateProblems = (workflow) => {
  const problems = [];
  for (const job of ["changes", ...kindJobs]) {
    if (!(workflow.jobs?.e2e?.needs ?? []).includes(job)) {
      problems.push(`the main e2e check must depend on ${job}`);
    }
  }
  if (workflow.jobs?.["console-runtime-e2e"]) {
    const smoke = workflow.jobs["console-runtime-e2e"].steps?.find(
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

const kindSeparationProblems = ({ jobs = {} }) =>
  kindJobs
    .filter((job) => jobs[job] || jobs.ci?.needs?.includes(job))
    .map((job) => `${job} must stay outside the required ci workflow`);

const unitGateProblems = (workflow) => {
  const problems = [];
  const testCommand = "node scripts/ci-workspaces.mjs test";
  const unitStep = workflow.jobs?.["unit-tests"]?.steps?.find(
    (step) => step.name === "Unit tests (including Console)"
  );
  if (
    unitStep?.run !== testCommand ||
    !hasWorkspaceScope(unitStep) ||
    unitStep.env?.CI_VITEST_SHARD !== `\${{ ${fullSuiteScope} && '1/2' || '' }}`
  ) {
    problems.push("missing required step: Unit tests (including Console)");
  }
  const shardStep = workflow.jobs?.["unit-tests-shard-2"]?.steps?.find(
    (step) => step.name === "Unit tests (Vitest shard 2/2)"
  );
  if (
    shardStep?.run !== testCommand ||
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

const stageCondition =
  "needs.changes.outputs.images != '[]' && github.event_name != 'pull_request' && github.ref == 'refs/heads/main'";
const stageSettled =
  "(needs.stage.result == 'success' || needs.stage.result == 'failure')";

const successClause = (name) => `needs.${name}.result == 'success'`;
const resultClause = (name) =>
  Object.hasOwn(optionalScopes, name)
    ? `(${successClause(name)} || needs.${name}.result == 'skipped')`
    : successClause(name);
const resultTest = (name) => {
  const test = `test "\${{ needs.${name}.result }}"`;
  return Object.hasOwn(optionalScopes, name)
    ? `${test} = success || ${test} = skipped`
    : `${test} = success`;
};
const aggregateStep = (jobs) =>
  jobs.ci?.steps?.find(
    (step) => step.name === "Require Console and repository checks"
  );
const aggregateGuard = `test "\${{ contains(needs.*.result, 'failure') || contains(needs.*.result, 'cancelled') }}" = false`;
const strictlyRequiredJobs = ["changes", ...coreJobs];
const requiredJobs = [...strictlyRequiredJobs, ...optionalJobs];
const independentJobProblems = (jobs) => {
  const problems = [];
  for (const name of strictlyRequiredJobs) {
    const job = jobs[name];
    if (!job || Object.hasOwn(job, "needs") || Object.hasOwn(job, "if")) {
      problems.push(`${name} must start independently`);
    }
  }
  return problems;
};
const imageGateMatches = (name, clauses) => {
  const imageClauses =
    name === "publish"
      ? [...stageCondition.split(" && "), stageSettled]
      : [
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
const gateProblems = ({ jobs = {} }) => {
  const problems = independentJobProblems(jobs);
  const aggregate = aggregateStep(jobs);
  const aggregateTests = String(aggregate?.run).trim().split(/\n\s*/u);
  if (
    jobs.ci?.if !== "always()" ||
    !aggregateTests.includes(aggregateGuard) ||
    Object.hasOwn(aggregate, "if") ||
    Object.hasOwn(aggregate, "continue-on-error") ||
    Object.hasOwn(jobs.ci, "continue-on-error")
  ) {
    problems.push("ci must always reject failed or cancelled dependencies");
  }
  for (const downstream of ["ci", "build", "publish"]) {
    const gate = jobs[downstream];
    const clauses = String(gate?.if).split(/\s+&&\s+/u);
    for (const name of requiredJobs) {
      if (!gate?.needs?.includes(name)) {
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
    if (downstream !== "ci" && !imageGateMatches(downstream, clauses)) {
      problems.push(
        `${downstream} must explicitly gate image work on scope and dependency results`
      );
    }
  }
  return problems;
};

const releaseCommand = /cosign\s+(?:sign|attest)\b|imagetools\s+create\b/u;

const releaseOutsidePublishProblems = (jobs) => {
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

const publishReleaseProblems = (publish) => {
  const script = (publish?.steps ?? [])
    .map((step) => String(step.run ?? ""))
    .join("\n");
  const signAt = script.indexOf("cosign sign --yes");
  const tagAt = script.indexOf("docker buildx imagetools create");
  const attestAt = script.indexOf("cosign attest --yes --type slsaprovenance1");
  if (signAt === -1 || tagAt === -1 || signAt >= tagAt || attestAt === -1) {
    return [
      "publish must sign staged digests before tagging and attest provenance",
    ];
  }
  return [];
};

// `stage` pushes while the checks are still running, so it must leave nothing
// deployable: no tag, and no way to sign or attest.
const stagedImageProblems = ({ jobs = {} }) => {
  const problems = [];
  const stage = jobs.stage ?? {};
  if (String(stage.needs) !== "changes" || stage.if !== stageCondition) {
    problems.push("stage must run on main alongside the checks, after changes");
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
        Object.hasOwn(step.with, "tags") ||
        Object.hasOwn(step.with, "push")
    )
  ) {
    problems.push("stage must push by digest without a tag");
  }
  problems.push(...releaseOutsidePublishProblems(jobs));
  if (
    !jobs.publish?.needs?.includes("stage") ||
    !String(jobs.publish?.if).includes(stageSettled)
  ) {
    problems.push("publish must wait for stage");
  }
  problems.push(...publishReleaseProblems(jobs.publish));
  if (!jobs.ci?.needs?.includes("stage")) {
    problems.push("ci must depend on stage");
  }
  return problems;
};

const scopeSelectionProblems = (workflow) => {
  const problems = [];
  for (const jobName of ["changes", ...coreJobs]) {
    const job = workflow.jobs?.[jobName];
    if (job?.permissions?.actions !== "read") {
      problems.push(`${jobName} must request actions: read for main scoping`);
    }
    const scopeStep = job?.steps?.find((step) => step.id === "scope");
    if (
      scopeStep?.run !== "node scripts/ci-workspaces.mjs scope" ||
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

const checkoutStep = (job) =>
  job?.steps?.find((step) => String(step.uses).startsWith("actions/checkout@"));
const checkConfig = "tsconfig.check.json";
const scopeInputs = [
  "scripts/ci-workspaces.mjs",
  checkConfig,
  "packages/github/vitest.config.ts",
  ...JSON.parse(readFileSync(checkConfig, "utf-8")).references.map(
    ({ path }) => `${path}/package.json`
  ),
];
const changesScopeProblems = (changes) => {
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
  for (const flag of new Set(Object.values(optionalScopes))) {
    if (changes?.outputs?.[flag] !== `\${{ steps.scope.outputs.${flag} }}`) {
      problems.push(`changes must export the ${flag} scope output`);
    }
  }
  return problems;
};

const optionalCheckoutPresent = (job) => {
  const checkout = checkoutStep(job);
  return (
    job?.permissions?.contents === "read" &&
    !Object.hasOwn(job.permissions, "actions") &&
    checkout &&
    !Object.hasOwn(checkout.with ?? {}, "fetch-depth")
  );
};
const optionalStepProblems = (jobName, steps) => {
  const problems = [];
  for (const [index, step] of steps.entries()) {
    if (
      Object.hasOwn(step, "if") &&
      !isCacheMissInstall(jobName, steps, index)
    ) {
      problems.push(
        `${jobName}: ${step.name ?? step.run ?? step.uses} must use job-level scope`
      );
    }
    if (
      step.id === "scope" ||
      step.run === "node scripts/ci-workspaces.mjs scope"
    ) {
      problems.push(`${jobName} must reuse scope from changes`);
    }
    if (Object.hasOwn(step, "continue-on-error")) {
      problems.push(`${jobName} steps must not set continue-on-error`);
    }
  }
  for (const command of fixtureCommands[jobName] ?? []) {
    if (
      !steps.some((step) =>
        String(step.run)
          .split("\n")
          .some(
            (line) =>
              line.trim() === command || line.trim().startsWith(`${command} `)
          )
      )
    ) {
      problems.push(`${jobName} must run ${command}`);
    }
  }
  return problems;
};

const optionalJobProblems = (workflow) => {
  const problems = [];
  for (const [jobName, flag] of Object.entries(optionalScopes)) {
    const job = workflow.jobs?.[jobName];
    const condition = `needs.changes.outputs.${flag} != 'false'`;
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

const scopedJobProblems = (workflow) => {
  const problems = [
    ...scopeSelectionProblems(workflow),
    ...changesScopeProblems(workflow.jobs?.changes),
    ...optionalJobProblems(workflow),
  ];
  for (const jobName of [
    "check",
    "unit-tests",
    "console-gallery",
    "console-perf",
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

const kustomizedDirs = (dir) => {
  const { components = [], resources = [] } = YAML.parse(
    readFileSync(`${dir}/kustomization.yaml`, "utf-8")
  );
  return [...resources, ...components]
    .map((entry) => nodePath.posix.join(dir, entry))
    .filter((path) => statSync(path, { throwIfNoEntry: false })?.isDirectory())
    .flatMap((path) => [path, ...kustomizedDirs(path)]);
};
const homeRenderProblems = (bases) => {
  const rendered = new Set(
    kustomizedDirs("clusters/home").filter((dir) =>
      /^deploy\/[^/]+\/base$/u.test(dir)
    )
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

const problemsFor = (workflow) => {
  const problems = [];
  const steps = workflow.jobs?.check?.steps ?? [];
  for (const [name, command] of required) {
    const step = steps.find((candidate) => candidate.name === name);
    if (!step) {
      problems.push(`missing required step: ${name}`);
    } else if (!String(step.run).includes(command)) {
      problems.push(`${name} does not run ${command}`);
    } else if (
      name === "Typecheck (including Console)" &&
      !hasWorkspaceScope(step)
    ) {
      problems.push(`${name} must use the selected workspaces`);
    }
  }
  problems.push(
    ...scopedJobProblems(workflow),
    ...unitGateProblems(workflow),
    ...gateProblems(workflow),
    ...galleryGateProblems(workflow),
    ...stagedImageProblems(workflow),
    ...validateProblems(workflow)
  );
  return problems;
};

const missingUnitFixture = (workflow) => {
  const copy = structuredClone(workflow);
  const job = copy.jobs["unit-tests"];
  job.steps = job.steps.filter(
    (step) => step.name !== "Unit tests (including Console)"
  );
  return copy;
};

const missingUnitDependencyFixture = (workflow) => {
  const copy = structuredClone(workflow);
  copy.jobs.publish.needs = copy.jobs.publish.needs.filter(
    (job) => job !== "unit-tests"
  );
  return copy;
};

const lateInstallFixture = (workflow) => {
  const copy = structuredClone(workflow);
  const {
    jobs: {
      validate: { steps },
    },
  } = copy;
  const [install] = steps.splice(
    steps.findIndex((step) =>
      String(step.run).includes("npm ci --ignore-scripts")
    ),
    1
  );
  steps.splice(
    steps.findIndex((step) =>
      String(step.run).includes("./scripts/verify.sh")
    ) + 1,
    0,
    install
  );
  return copy;
};

const missingNodeFixture = (workflow) => {
  const copy = structuredClone(workflow);
  copy.jobs.validate.steps = copy.jobs.validate.steps.filter(
    (step) => !String(step.uses).startsWith("actions/setup-node@")
  );
  return copy;
};

const missingTypeScriptFixtures = (workflow) => {
  const copy = structuredClone(workflow);
  copy.jobs[tsFixturesJob].steps = copy.jobs[tsFixturesJob].steps.filter(
    (step) => step.name !== tsFixturesName
  );
  return copy;
};

const changedTypeScriptFixtures = (workflow, change) => {
  const copy = structuredClone(workflow);
  copy.jobs[tsFixturesJob].steps = copy.jobs[tsFixturesJob].steps.map((step) =>
    step.name === tsFixturesName ? change(step) : step
  );
  return copy;
};

const missingKnowledgeSuccessRequirementFixture = (workflow) => {
  const copy = structuredClone(workflow);
  copy.jobs.publish.if =
    "needs.changes.outputs.images != '[]' && github.event_name != 'pull_request' && github.ref == 'refs/heads/main'";
  return copy;
};

const missingGalleryAxeFixture = (workflow) => {
  const copy = structuredClone(workflow);
  const gallery = copy.jobs["console-gallery"];
  gallery.steps = gallery.steps.filter(
    (step) => step.name !== "Console Gallery keyboard and axe"
  );
  return copy;
};

const missingConsoleDisposableOptInFixture = (workflow) => {
  const copy = structuredClone(workflow);
  const smoke = copy.jobs["console-runtime-e2e"].steps.find(
    (step) => step.run === "node apps/console/e2e/runtime/main.ts"
  );
  delete smoke.env?.CONSOLE_E2E_DISPOSABLE;
  return copy;
};

const emptyScope = {
  console: false,
  deployer: false,
  knowledgePostgres: false,
  photos: false,
  photosRuntime: false,
  shellFixtures: false,
  typescriptFixtures: false,
  workspaces: [],
};
const fullScope = {
  console: true,
  deployer: true,
  knowledgePostgres: true,
  photos: true,
  photosRuntime: true,
  shellFixtures: true,
  typescriptFixtures: true,
  workspaces: "all",
};
const unknownPackageScope = {
  photos: true,
  typescriptFixtures: true,
  workspaces: "all",
};
const scopeFixtures = [
  [null, fullScope],
  [[], {}],
  [
    ["packages/design/src/panel.ts"],
    { console: true, workspaces: ["apps/console", "packages/design"] },
  ],
  [
    ["packages/pg/src/live.ts"],
    { knowledgePostgres: true, workspaces: ["apps/knowledge", "packages/pg"] },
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
        "apps/factory/medic",
        "apps/factory/orchestrator",
        "apps/factory/reviewer",
        "apps/knowledge",
        "packages/api",
        "packages/domain",
        "packages/fixtures",
        "packages/k8s",
        "packages/knowledge-client",
        "packages/victoriametrics",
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
  [["package-lock.json"], fullScope],
  [["package.json"], fullScope],
  [[".npmrc"], fullScope],
  [[".github/workflows/ci.yaml"], fullScope],
  [["scripts/ci-gates.mjs"], fullScope],
  [["scripts/ci-workspaces.mjs"], fullScope],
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
      shellFixtures: true,
      workspaces: ["apps/photos"],
    },
  ],
  [["deploy/photos/tests/runtime.ts"], { photos: true, photosRuntime: true }],
  [["deploy/photos-archive/tests/runtime.ts"], {}],
  [["deploy/loki/base/alloy.yaml"], { photos: true, typescriptFixtures: true }],
  // #829 and #826: bases that clusters/home does not render.
  [
    [
      "deploy/kured/README.md",
      "deploy/kured/base/kustomization.yaml",
      "deploy/kured/base/upstream.yaml",
    ],
    {},
  ],
  [["deploy/nas-backup/README.md", "deploy/nas-backup/base/jobs.yaml"], {}],
  [
    [
      "deploy/kured/base/upstream.yaml",
      "clusters/home/base/kustomization.yaml",
    ],
    { photos: true, typescriptFixtures: true },
  ],
  [["deploy/knowledge/base/netpol.yaml"], { typescriptFixtures: true }],
  [["deploy/eso/base/eso.yaml"], { typescriptFixtures: true }],
  [
    ["deploy/components/labels/kustomization.yaml"],
    { photos: true, typescriptFixtures: true },
  ],
  [["tools/resource-guard/build.sh"], { shellFixtures: true }],
  [["deploy/example/tests/smoke.test.sh"], { shellFixtures: true }],
  [["scripts/run-shell-fixtures.sh"], { shellFixtures: true }],
  [
    ["scripts/ci/run-shell-fixtures.ts"],
    { shellFixtures: true, workspaces: ["scripts/ci"] },
  ],
  [["tools/postgres-ops/tests/fixture.test.ts"], { typescriptFixtures: true }],
  [["scripts/tailnet.jq"], { typescriptFixtures: true }],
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
        "apps/factory/medic",
        "apps/factory/orchestrator",
        "apps/factory/reviewer",
        "apps/factory/security",
        "apps/hermes",
        "apps/knowledge",
        "deploy/deployer",
        "deploy/email-classifier",
        "deploy/image-policy",
        "packages/fixtures",
        "packages/process",
        "scripts/ci",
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
    ["scripts/install-ci-tools.sh"],
    { photos: true, shellFixtures: true, typescriptFixtures: true },
  ],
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
    ["apps/factory/github-app/token-service.ts"],
    {
      console: false,
      workspaces: ["apps/factory/collector", "apps/factory/github-app"],
    },
  ],
  [
    ["apps/factory/lib/labels.json"],
    {
      console: false,
      shellFixtures: true,
      typescriptFixtures: true,
      workspaces: [
        "apps/factory/collector",
        "apps/factory/orchestrator",
        "apps/factory/reviewer",
        "packages/domain",
      ],
    },
  ],
  [
    ["deploy/factory/base/profile-code-pr.yaml"],
    {
      photos: true,
      shellFixtures: true,
      typescriptFixtures: true,
      workspaces: ["apps/factory/orchestrator"],
    },
  ],
  [
    ["apps/factory/worker/lifecycle.ts"],
    { shellFixtures: true, typescriptFixtures: true },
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
for (const [paths, expected] of scopeFixtures) {
  deepStrictEqual(
    scopeForPaths(paths),
    { ...emptyScope, ...expected },
    JSON.stringify(paths)
  );
}

const shaA = "a".repeat(40);
const shaB = "b".repeat(40);
const stubExec = (responses) => (command, args) => {
  const key = `${command} ${args[0] ?? ""}`.trim();
  if (!(key in responses)) {
    throw new Error(`Unexpected command: ${command} ${args.join(" ")}`);
  }
  return responses[key];
};
const baseFixtures = [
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
for (const [label, env, responses, expected] of baseFixtures) {
  deepStrictEqual(resolveBaseCommit(env, stubExec(responses)), expected, label);
}

const workflow = YAML.parse(readFileSync(".github/workflows/ci.yaml", "utf-8"));
const e2e = YAML.parse(readFileSync(".github/workflows/e2e.yaml", "utf-8"));
const [fixtureSuite] = vitestFixtureSuites;
const fixtures = [
  [missingUnitFixture(workflow), "Unit tests (including Console)"],
  [missingUnitDependencyFixture(workflow), "publish must depend on unit-tests"],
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
      run: step.run.replace(workerJobFixture, ""),
    })),
    `TypeScript fixtures must run ${workerJobFixture} with Vitest`,
  ],
  [
    changedTypeScriptFixtures(workflow, (step) => ({
      ...step,
      run: step.run.replace(fixtureSuite, ""),
    })),
    `TypeScript fixtures must include ${fixtureSuite}`,
  ],
  [
    missingKnowledgeSuccessRequirementFixture(workflow),
    "publish must require knowledge-postgres to succeed",
  ],
  [missingGalleryAxeFixture(workflow), "Console Gallery keyboard and axe"],
];
const missingHeadlessShell = structuredClone(workflow);
missingHeadlessShell.jobs["console-perf"].steps.find(
  (step) => step.run === "npx playwright install --only-shell chromium"
).run = "npx playwright install --no-shell chromium";
fixtures.push([
  missingHeadlessShell,
  "Console production gate must run after scoped Chromium installation in console-perf, not check",
]);
const missingDeployerScope = structuredClone(workflow);
delete missingDeployerScope.jobs.validate.steps.find(
  (step) => step.run === "./scripts/verify.sh"
).env.VERIFY_DEPLOYER;
fixtures.push([missingDeployerScope, "validate must pass the deployer scope"]);
for (const [name, flag] of Object.entries(optionalScopes)) {
  const unscoped = structuredClone(workflow);
  delete unscoped.jobs[name].if;
  fixtures.push([unscoped, `${name} must use needs.changes.outputs.${flag}`]);
  const independent = structuredClone(workflow);
  delete independent.jobs[name].needs;
  fixtures.push([independent, `${name} must depend only on changes`]);
  for (const downstream of ["ci", "build", "publish"]) {
    const missing = structuredClone(workflow);
    const job = missing.jobs[downstream];
    job.needs = job.needs.filter((dependency) => dependency !== name);
    fixtures.push([missing, `${downstream} must depend on ${name}`]);
    for (const keptResult of [0, 1]) {
      const rejectedResult = structuredClone(workflow);
      if (downstream === "ci") {
        const step = aggregateStep(rejectedResult.jobs);
        const test = resultTest(name);
        step.run = step.run.replace(test, test.split(" || ")[keptResult]);
      } else {
        const gate = rejectedResult.jobs[downstream];
        const clause = resultClause(name);
        gate.if = gate.if.replace(
          clause,
          clause.slice(1, -1).split(" || ")[keptResult]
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
fullSmokeInstall.jobs["photos-runtime-smoke"].steps.find(
  (step) => step.run === fixtureInstallFor("photos-runtime-smoke")
).run = fixtureInstall;
fixtures.push([
  fullSmokeInstall,
  "photos-runtime-smoke must install dependencies before node deploy/photos/tests/runtime.ts",
]);
for (const change of [
  (steps) => (steps.find((step) => step.run === fixtureInstall).if = "false"),
  (steps) =>
    steps.splice(
      steps.findIndex((step) => step.id === cacheId),
      1
    ),
  (steps) => {
    const cache = steps.find((step) => step.id === cacheId);
    cache.with.key = cache.with.key.replace("-ignore-scripts-", "-full-");
  },
]) {
  const copy = structuredClone(workflow);
  change(copy.jobs.validate.steps);
  fixtures.push([copy, "validate must install dependencies before verify.sh"]);
}
for (const field of ["if", "continue-on-error"]) {
  const copy = structuredClone(workflow);
  const verify = copy.jobs.validate.steps.find(
    (step) => step.run === "./scripts/verify.sh"
  );
  verify[field] = field === "if" ? cacheMiss : true;
  fixtures.push([copy, "validate must run all checks without conditions"]);
}
for (const name of strictlyRequiredJobs) {
  const missing = structuredClone(workflow);
  missing.jobs.ci.needs = missing.jobs.ci.needs.filter((job) => job !== name);
  fixtures.push([missing, `ci must depend on ${name}`]);
  const serialized = structuredClone(workflow);
  serialized.jobs[name].needs = ["check"];
  fixtures.push([serialized, `${name} must start independently`]);
}
const missingScopeOutput = structuredClone(workflow);
delete missingScopeOutput.jobs.changes.outputs.unit_tests_shard_2;
fixtures.push([
  missingScopeOutput,
  "changes must export the unit_tests_shard_2 scope output",
]);
const missingScopeManifest = structuredClone(workflow);
const sparse = checkoutStep(missingScopeManifest.jobs.changes).with;
sparse["sparse-checkout"] = sparse["sparse-checkout"].replace(
  "/apps/factory/*/package.json",
  ""
);
fixtures.push([
  missingScopeManifest,
  "changes sparse checkout must include apps/factory/github-app/package.json",
]);
const stagePush = ({ jobs }) =>
  jobs.stage.steps.find((step) => step.id === "push");
for (const [change, expected] of [
  [({ jobs }) => (jobs.stage.needs = ["changes", "check"]), "stage must run"],
  [({ jobs }) => (jobs.stage.if = "always()"), "stage must run"],
  [
    (copy) => (stagePush(copy).with.tags = "ghcr.io/example:latest"),
    "stage must push by digest",
  ],
  [
    (copy) => (stagePush(copy).with.outputs = "type=registry"),
    "stage must push by digest",
  ],
  [
    ({ jobs }) => (jobs.stage.permissions["id-token"] = "write"),
    "stage must not hold a signing identity",
  ],
  [
    ({ jobs }) => jobs.stage.steps.push({ run: "cosign sign --yes image" }),
    "stage must not sign, attest or tag",
  ],
  [
    ({ jobs }) =>
      jobs.stage.steps.push({ run: "docker buildx imagetools create image" }),
    "stage must not sign, attest or tag",
  ],
  [
    ({ jobs }) =>
      (jobs.publish.needs = jobs.publish.needs.filter(
        (job) => job !== "stage"
      )),
    "publish must wait for stage",
  ],
  [
    ({ jobs }) =>
      (jobs.publish.if = jobs.publish.if.replace("needs.stage.result", "x")),
    "publish must wait for stage",
  ],
  [
    ({ jobs }) => {
      const release = jobs.publish.steps.find((step) =>
        String(step.run).includes("cosign sign --yes")
      );
      release.run = release.run.replace("cosign sign --yes", "# skipped sign");
    },
    "publish must sign staged digests before tagging and attest provenance",
  ],
  [
    ({ jobs }) =>
      (jobs.ci.needs = jobs.ci.needs.filter((job) => job !== "stage")),
    "ci must depend on stage",
  ],
]) {
  const copy = structuredClone(workflow);
  change(copy);
  fixtures.push([copy, expected]);
}
for (const [fixture, expected] of fixtures) {
  if (!problemsFor(fixture).some((problem) => problem.includes(expected))) {
    console.error("ci gates: missing-gate regression fixture was not caught");
    process.exit(1);
  }
}
for (const [bases, expected] of [
  [homeRenderBases.slice(1), `must include ${homeRenderBases[0]}`],
  [[...homeRenderBases, "deploy/kured/base"], "lists deploy/kured/base"],
]) {
  if (
    !homeRenderProblems(bases).some((problem) => problem.includes(expected))
  ) {
    console.error("ci gates: stale home render list was not caught");
    process.exit(1);
  }
}
const workerJobWithOptions = changedTypeScriptFixtures(workflow, (step) => ({
  ...step,
  run: step.run.replace(workerJobFixture, `--reporter=dot ${workerJobFixture}`),
}));
if (problemsFor(workerJobWithOptions).length) {
  console.error(
    "ci gates: Worker Job fixture with additional options was rejected"
  );
  process.exit(1);
}
const missingRuntimeDependency = structuredClone(e2e);
missingRuntimeDependency.jobs.e2e.needs =
  missingRuntimeDependency.jobs.e2e.needs.filter(
    (job) => job !== "console-runtime-e2e"
  );
for (const [fixture, expected] of [
  [
    missingConsoleDisposableOptInFixture(e2e),
    "Console runtime smoke must opt in to its disposable Kind cluster",
  ],
  [missingRuntimeDependency, "e2e check must depend on console-runtime-e2e"],
]) {
  if (
    !runtimeGateProblems(fixture).some((problem) => problem.includes(expected))
  ) {
    console.error(
      "ci gates: missing-e2e-gate regression fixture was not caught"
    );
    process.exit(1);
  }
}
const problems = [
  ...problemsFor(workflow),
  ...kindSeparationProblems(workflow),
  ...runtimeGateProblems(e2e),
  ...homeRenderProblems(homeRenderBases),
];
if (problems.length) {
  console.error(`ci gates: ${problems.length} problem(s)`);
  for (const problem of problems) {
    console.error(`  ${problem}`);
  }
  process.exit(1);
}
console.log(
  "ci gates: required Console and fixture gates present and enforced"
);
