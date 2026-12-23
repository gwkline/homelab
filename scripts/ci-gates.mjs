#!/usr/bin/env node
// Keep the single required CI check tied to the Console and fixture gates it promises.
import { deepStrictEqual } from "node:assert/strict";
import { readFileSync } from "node:fs";

import YAML from "yaml";

import { resolveBaseCommit, scopeForPaths } from "./ci-workspaces.mjs";

const required = new Map([
  ["Lint (including Console)", "npm run lint"],
  ["Format check", "oxfmt --check ."],
  ["Typecheck (including Console)", "node scripts/ci-workspaces.mjs typecheck"],
]);

const tsFixturesJob = "typescript-fixtures";
const tsFixturesName = "TypeScript fixture tests";
const nodeFixtureFiles = ["apps/factory/orchestrator/tests/worker-job.test.ts"];
const vitestFixtureSuites = [
  "deploy/image-policy",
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
  for (const key of ["if", "continue-on-error"]) {
    if (Object.hasOwn(step, key)) {
      problems.push(
        `${tsFixturesJob}: TypeScript fixtures must not set ${key}`
      );
    }
  }
  const run = String(step.run);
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

const consoleScope = "steps.scope.outputs.console != 'false'";
const fullSuiteScope = "steps.scope.outputs.workspaces == 'all'";
const workspaceOutput = `\${{ steps.scope.outputs.workspaces }}`;
const setupNode = "actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020";
const npmInstall = "npm ci --no-audit --no-fund";
const fixtureInstall = "npm ci --ignore-scripts --no-audit --no-fund";

const hasWorkspaceScope = (step) =>
  step?.if === "steps.scope.outputs.workspaces != '[]'" &&
  step.env?.CI_WORKSPACES === workspaceOutput;

const verifyDependencies = (
  job,
  steps,
  check,
  matchesCheck = (step) => step.run === `./scripts/${check}` && !step.if
) => {
  const problems = [];
  const checkIndex = steps.findIndex(matchesCheck);
  const installIndex = steps.findIndex(
    (step) => step.run === fixtureInstall && !step.if
  );
  const nodeIndex = steps.findIndex(
    (step) => step.uses === setupNode && !step.if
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

const validateProblems = (workflow) => {
  const validate = workflow.jobs?.validate?.steps ?? [];
  const fixtures = workflow.jobs?.["shell-fixtures"]?.steps ?? [];
  const script = "run-shell-fixtures.sh";
  const { checkIndex, problems } = verifyDependencies(
    "shell-fixtures",
    fixtures,
    script
  );
  if (
    !fixtures
      .slice(0, Math.max(0, checkIndex))
      .some(
        (step) =>
          !step.if && String(step.run).includes("./scripts/install-ci-tools.sh")
      ) ||
    validate.some((step) => String(step.run).includes(`./scripts/${script}`))
  ) {
    problems.push(
      "Shell fixture tests must run with pinned tools outside validate"
    );
  }
  const validation = verifyDependencies("validate", validate, "verify.sh");
  const tsFixtures = workflow.jobs?.[tsFixturesJob]?.steps ?? [];
  const tsValidation = verifyDependencies(
    tsFixturesJob,
    tsFixtures,
    tsFixturesName,
    (step) => step.name === tsFixturesName
  );
  return [
    ...validation.problems,
    ...problems,
    ...tsValidation.problems,
    ...tsFixtureProblems(tsFixtures[tsValidation.checkIndex]),
  ];
};

const browserGatePresent = (steps, name, command) => {
  const browserIndex = steps.findIndex(
    (step) =>
      step.run === "npx playwright install chromium" && step.if === consoleScope
  );
  return (
    browserIndex !== -1 &&
    steps
      .slice(browserIndex + 1)
      .some(
        (step) =>
          step.name === name &&
          step.if === consoleScope &&
          String(step.run).includes(command)
      )
  );
};

const galleryGateProblems = (workflow) => {
  const problems = [];
  const galleryName = "Console Gallery keyboard and axe";
  const gallery = workflow.jobs?.["console-gallery"]?.steps ?? [];
  const check = workflow.jobs?.check?.steps ?? [];
  if (
    !browserGatePresent(
      gallery,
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
      check,
      "Console production build, budgets, and production smoke",
      "vite build && npm run perf"
    )
  ) {
    problems.push(
      "Console production gate must run after scoped Chromium installation in check"
    );
  }
  return problems;
};

const kindJobs = ["console-runtime-e2e", "console-e2e", "manifest-smoke"];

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
    shardStep.if !== fullSuiteScope ||
    shardStep.env?.CI_WORKSPACES !== workspaceOutput ||
    shardStep.env?.CI_VITEST_SHARD !== "2/2"
  ) {
    problems.push(
      "missing required full-suite step: Unit tests (Vitest shard 2/2)"
    );
  }
  return problems;
};

const parallelJobs = [
  "console-gallery",
  "unit-tests-shard-2",
  "shell-fixtures",
  tsFixturesJob,
  "photos-fixtures",
  "photos-runtime-smoke",
];
const parallelGateProblems = ({ jobs = {} }, aggregate) => {
  const problems = [];
  for (const name of ["unit-tests", ...parallelJobs]) {
    const job = jobs[name];
    if (!job || job.needs?.length || job.if) {
      problems.push(`${name} must start independently; skip only steps`);
    }
    for (const downstream of ["ci", "build", "publish"]) {
      const gate = jobs[downstream];
      if (!gate?.needs?.includes(name)) {
        problems.push(`${downstream} must depend on ${name}`);
      }
      const requiresSuccess =
        downstream === "ci"
          ? aggregate
              .split("\n")
              .includes(`test "\${{ needs.${name}.result }}" = success`)
          : String(gate?.if).includes(`needs.${name}.result == 'success'`);
      if (!requiresSuccess) {
        problems.push(`${downstream} must require ${name} to succeed`);
      }
    }
  }
  return problems;
};

const knowledgePostgresGateProblems = (workflow) => {
  const problems = [];
  const job = workflow.jobs?.["knowledge-postgres"];
  if (
    !(job?.needs ?? []).includes("changes") ||
    job?.if !== "needs.changes.outputs.knowledge_postgres == 'true'"
  ) {
    problems.push(
      "knowledge-postgres must depend on changes and gate on knowledge_postgres"
    );
  }
  for (const downstream of ["build", "publish"]) {
    const target = workflow.jobs?.[downstream];
    const condition = String(target?.if ?? "");
    if (
      !(target?.needs ?? []).includes("knowledge-postgres") ||
      !condition.includes("always()") ||
      !condition.includes("needs.knowledge-postgres.result == 'skipped'")
    ) {
      problems.push(
        `${downstream} must depend on knowledge-postgres and allow it to be skipped`
      );
    }
  }
  return problems;
};

const scopeSelectionProblems = (workflow) => {
  const problems = [];
  for (const jobName of [
    "check",
    "unit-tests",
    "console-gallery",
    "unit-tests-shard-2",
  ]) {
    const job = workflow.jobs?.[jobName];
    if (job?.permissions?.actions !== "read") {
      problems.push(`${jobName} must request actions: read for main scoping`);
    }
    const scopeStep = job?.steps?.find((step) => step.id === "scope");
    if (
      scopeStep?.run !== "node scripts/ci-workspaces.mjs scope" ||
      scopeStep.if ||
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

const scopedJobProblems = (workflow) => {
  const problems = scopeSelectionProblems(workflow);
  for (const [jobName, condition] of [
    ["console-gallery", consoleScope],
    ["unit-tests-shard-2", fullSuiteScope],
  ]) {
    const steps = workflow.jobs?.[jobName]?.steps ?? [];
    if (
      !steps.some(
        (step) =>
          step.uses === setupNode &&
          step.with?.["node-version"] === 24 &&
          step.if === condition
      ) ||
      !steps.some((step) => step.run === npmInstall && step.if === condition)
    ) {
      problems.push(
        `${jobName} must scope Node 24 and dependency installation to its checks`
      );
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
  const aggregate = (workflow.jobs?.ci?.steps ?? [])
    .map((step) => String(step.run))
    .join("\n");
  if (!/needs\.check\.result.*success/su.test(aggregate)) {
    problems.push("the required ci check does not require check to succeed");
  }
  problems.push(
    ...scopedJobProblems(workflow),
    ...unitGateProblems(workflow),
    ...parallelGateProblems(workflow, aggregate),
    ...galleryGateProblems(workflow),
    ...knowledgePostgresGateProblems(workflow),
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

const missingKnowledgeSkippedHandlingFixture = (workflow) => {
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

const fullScope = { console: true, workspaces: "all" };
const scopeFixtures = [
  [null, fullScope],
  [["packages/design/src/panel.ts"], fullScope],
  [["packages/pg/src/live.ts"], { console: false, workspaces: "all" }],
  [["package-lock.json"], fullScope],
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
      workspaces: ["apps/factory/collector", "packages/domain"],
    },
  ],
  [
    ["apps/console/web/src/shell.ts"],
    { console: true, workspaces: ["apps/console"] },
  ],
  [
    ["deploy/console/base/rbac.yaml"],
    { console: true, workspaces: ["apps/console", "packages/k8s"] },
  ],
];
for (const [paths, expected] of scopeFixtures) {
  deepStrictEqual(scopeForPaths(paths), expected, JSON.stringify(paths));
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
const [nodeFixture] = nodeFixtureFiles;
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
    "TypeScript fixtures must not set if",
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
      run: step.run.replace(nodeFixture, ""),
    })),
    `TypeScript fixtures must run node --test ${nodeFixture}`,
  ],
  [
    changedTypeScriptFixtures(workflow, (step) => ({
      ...step,
      run: step.run.replace(fixtureSuite, ""),
    })),
    `TypeScript fixtures must include ${fixtureSuite}`,
  ],
  [
    missingKnowledgeSkippedHandlingFixture(workflow),
    "publish must depend on knowledge-postgres and allow it to be skipped",
  ],
  [missingGalleryAxeFixture(workflow), "Console Gallery keyboard and axe"],
];
for (const name of parallelJobs) {
  const missing = structuredClone(workflow);
  missing.jobs.ci.needs = missing.jobs.ci.needs.filter((job) => job !== name);
  fixtures.push([missing, `ci must depend on ${name}`]);
  const serialized = structuredClone(workflow);
  serialized.jobs[name].needs = ["check"];
  fixtures.push([serialized, `${name} must start independently`]);
}
for (const [fixture, expected] of fixtures) {
  if (!problemsFor(fixture).some((problem) => problem.includes(expected))) {
    console.error("ci gates: missing-gate regression fixture was not caught");
    process.exit(1);
  }
}
const reorderedNodeFixtures = changedTypeScriptFixtures(workflow, (step) => ({
  ...step,
  run: step.run.replace("node --test ", "node --test new.test.ts "),
}));
if (problemsFor(reorderedNodeFixtures).length) {
  console.error("ci gates: reordered Node fixtures were rejected");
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
