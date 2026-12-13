#!/usr/bin/env node
// Keep the single required CI check tied to the Console gates it promises.
import { readFileSync } from "node:fs";

import YAML from "yaml";

const required = new Map([
  ["Lint (including Console)", "npm run lint"],
  ["Format check", "oxfmt --check ."],
  ["Typecheck (including Console)", "npm run typecheck"],
  ["Unit tests (including Console)", "npm test"],
  [
    "Console production build, budgets, and production smoke",
    "vite build && npm run perf",
  ],
]);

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
  const aggregate = (workflow.jobs?.ci?.steps ?? [])
    .map((step) => String(step.run))
    .join("\n");
  if (!/needs\.check\.result.*success/su.test(aggregate)) {
    problems.push("the required ci check does not require check to succeed");
  }
  return problems;
};

const fixture = (workflow) => {
  const copy = structuredClone(workflow);
  copy.jobs.check.steps = copy.jobs.check.steps.filter(
    (step) => step.name !== "Unit tests (including Console)"
  );
  return copy;
};

const workflow = YAML.parse(readFileSync(".github/workflows/ci.yaml", "utf-8"));
const fixtureProblems = problemsFor(fixture(workflow));
if (
  !fixtureProblems.some((problem) =>
    problem.includes("Unit tests (including Console)")
  )
) {
  console.error("ci gates: missing-gate regression fixture was not caught");
  process.exit(1);
}
const problems = problemsFor(workflow);
if (problems.length) {
  console.error(`ci gates: ${problems.length} problem(s)`);
  for (const problem of problems) {
    console.error(`  ${problem}`);
  }
  process.exit(1);
}
console.log("ci gates: all required Console gates present and enforced");
