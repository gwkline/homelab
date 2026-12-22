#!/usr/bin/env node
// Keep the single required CI check tied to the Console gates it promises.
import { readFileSync } from "node:fs";

import YAML from "yaml";

const required = new Map([
  ["Lint (including Console)", "npm run lint"],
  ["Format check", "oxfmt --check ."],
  ["Typecheck (including Console)", "npm run typecheck"],
  [
    "Console production build, budgets, and production smoke",
    "vite build && npm run perf",
  ],
  [
    "Console Gallery keyboard and axe",
    "npx playwright test --config apps/console/e2e/overview/playwright.config.ts apps/console/e2e/overview/data-primitives.spec.ts apps/console/e2e/overview/primitives-a11y.spec.ts",
  ],
]);

const validateProblems = (validate) => {
  const problems = [];
  const verifyIndex = validate.findIndex((step) =>
    String(step.run).includes("./scripts/verify.sh")
  );
  const installIndex = validate.findIndex((step) =>
    String(step.run).includes("npm ci --ignore-scripts --no-audit --no-fund")
  );
  const nodeIndex = validate.findIndex(
    (step) =>
      step.uses ===
      "actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020"
  );
  const fixturesIndex = validate.findIndex(
    (step) => step.name === "Shell fixture tests"
  );
  if (nodeIndex === -1 || validate[nodeIndex]?.with?.["node-version"] !== 24) {
    problems.push("validate must set up pinned Node 24");
  }
  if (installIndex === -1) {
    problems.push("validate must install lockfile dependencies");
  }
  if (verifyIndex === -1 || installIndex === -1 || installIndex > verifyIndex) {
    problems.push("validate must install dependencies before verify.sh");
  }
  if (verifyIndex === -1 || nodeIndex === -1 || nodeIndex > verifyIndex) {
    problems.push("validate must set up Node before verify.sh");
  }
  if (
    fixturesIndex === -1 ||
    installIndex === -1 ||
    installIndex > fixturesIndex
  ) {
    problems.push(
      "validate shell fixtures must use the installed dependencies"
    );
  }
  if (
    validate.filter((step) => String(step.run).includes("npm ci")).length !== 1
  ) {
    problems.push("validate must reuse one npm install for its checks");
  }
  return problems;
};

const galleryGateProblems = (steps) => {
  const browserIndex = steps.findIndex((step) =>
    String(step.run).includes("npx playwright install chromium")
  );
  const galleryIndex = steps.findIndex(
    (step) => step.name === "Console Gallery keyboard and axe"
  );
  const productionIndex = steps.findIndex(
    (step) =>
      step.name === "Console production build, budgets, and production smoke"
  );
  if (
    browserIndex === -1 ||
    galleryIndex === -1 ||
    productionIndex === -1 ||
    galleryIndex <= browserIndex ||
    galleryIndex >= productionIndex
  ) {
    return [
      "Console Gallery keyboard and axe must run after Chromium installation and before the production performance gate",
    ];
  }
  return [];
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

const unitGateProblems = (workflow, aggregate) => {
  const problems = [];
  const unitStep = workflow.jobs?.["unit-tests"]?.steps?.find(
    (step) => step.name === "Unit tests (including Console)"
  );
  if (!String(unitStep?.run).includes("npm test")) {
    problems.push("missing required step: Unit tests (including Console)");
  }
  for (const job of ["ci", "build", "publish"]) {
    if (!(workflow.jobs?.[job]?.needs ?? []).includes("unit-tests")) {
      problems.push(`${job} must depend on unit-tests`);
    }
  }
  if (
    !/^test "\$\{\{ needs\.unit-tests\.result \}\}" = success$/mu.test(
      aggregate
    )
  ) {
    problems.push(
      "the required ci check does not require unit-tests to succeed"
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
    }
  }
  const checkSteps = workflow.jobs?.check?.steps ?? [];
  problems.push(...galleryGateProblems(checkSteps));
  const aggregate = (workflow.jobs?.ci?.steps ?? [])
    .map((step) => String(step.run))
    .join("\n");
  if (!/needs\.check\.result.*success/su.test(aggregate)) {
    problems.push("the required ci check does not require check to succeed");
  }
  problems.push(
    ...unitGateProblems(workflow, aggregate),
    ...validateProblems(workflow.jobs?.validate?.steps ?? [])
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

const missingGalleryAxeFixture = (workflow) => {
  const copy = structuredClone(workflow);
  copy.jobs.check.steps = copy.jobs.check.steps.filter(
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

const workflow = YAML.parse(readFileSync(".github/workflows/ci.yaml", "utf-8"));
const e2e = YAML.parse(readFileSync(".github/workflows/e2e.yaml", "utf-8"));
const fixtures = [
  [missingUnitFixture(workflow), "Unit tests (including Console)"],
  [missingUnitDependencyFixture(workflow), "publish must depend on unit-tests"],
  [lateInstallFixture(workflow), "install dependencies before verify.sh"],
  [missingNodeFixture(workflow), "set up pinned Node 24"],
  [missingGalleryAxeFixture(workflow), "Console Gallery keyboard and axe"],
];
for (const [fixture, expected] of fixtures) {
  if (!problemsFor(fixture).some((problem) => problem.includes(expected))) {
    console.error("ci gates: missing-gate regression fixture was not caught");
    process.exit(1);
  }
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
console.log("ci gates: all required Console gates present and enforced");
