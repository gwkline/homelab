import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
} from "node:fs";

import {
  FleetFixture,
  FleetInventory,
  FleetK3sVersion,
  FleetObservation,
  FleetTimestamp,
} from "@homelab/domain/fleet";
import type { FleetOnboardingPlan, FleetReport } from "@homelab/domain/fleet";
import { Schema } from "effect";

import type { CliOutcome } from "./errors.ts";
import { inspectFleet, planFleet } from "./fleet-policy.ts";
import { K3S_VERSION } from "./versions.ts";

const usage =
  "usage: fleet inspect|plan (--fixture PATH | --inventory PATH --observed PATH) [--format table|json] [--now ISO] [--max-age-hours N] [--expected-k3s-version VERSION]";
const options = new Set([
  "--fixture",
  "--inventory",
  "--observed",
  "--format",
  "--now",
  "--max-age-hours",
  "--expected-k3s-version",
]);

const parseFlags = (flags: readonly string[]) => {
  const values = new Map<string, string>();
  for (let index = 0; index < flags.length; index += 2) {
    const flag = flags[index];
    const value = flags[index + 1];
    if (
      flag === undefined ||
      !options.has(flag) ||
      values.has(flag) ||
      !value ||
      value.startsWith("--")
    ) {
      return;
    }
    values.set(flag, value);
  }
  return values;
};

const parseInput = (values: ReadonlyMap<string, string>) => {
  const fixture = values.get("--fixture");
  const inventory = values.get("--inventory");
  const observed = values.get("--observed");
  if (fixture && !inventory && !observed) {
    return { fixture };
  }
  if (!fixture && inventory && observed) {
    return { inventory, observed };
  }
};

const parseSettings = (values: ReadonlyMap<string, string>) => {
  const evaluatedAt = values.get("--now") ?? new Date().toISOString();
  const age = values.get("--max-age-hours") ?? "24";
  const maxAgeHours = Number(age);
  const expectedK3sVersion =
    values.get("--expected-k3s-version") ?? K3S_VERSION;
  if (
    !Schema.is(FleetTimestamp)(evaluatedAt) ||
    !/^\d+(?:\.\d+)?$/u.test(age) ||
    !Number.isFinite(maxAgeHours) ||
    maxAgeHours <= 0 ||
    !Schema.is(FleetK3sVersion)(expectedK3sVersion)
  ) {
    return;
  }
  return { evaluatedAt, expectedK3sVersion, maxAgeHours };
};

const parseArgs = (args: readonly string[]) => {
  const [command, ...flags] = args;
  if (command !== "inspect" && command !== "plan") {
    return;
  }
  const values = parseFlags(flags);
  if (values === undefined) {
    return;
  }
  const input = parseInput(values);
  const settings = parseSettings(values);
  const format = values.get("--format") ?? "table";
  if (!input || !settings || (format !== "table" && format !== "json")) {
    return;
  }
  return { command, format, input, settings } as const;
};

const readJson = (path: string): unknown => {
  // Do not block opening a FIFO before the regular-file check.
  // eslint-disable-next-line no-bitwise
  const file = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    if (!fstatSync(file).isFile()) {
      throw new Error("not a regular file");
    }
    return JSON.parse(readFileSync(file, "utf-8")) as unknown;
  } finally {
    closeSync(file);
  }
};

const strict = { onExcessProperty: "error" } as const;
const decodeFixture = Schema.decodeUnknownSync(FleetFixture, strict);
const decodeInventory = Schema.decodeUnknownSync(FleetInventory, strict);
const decodeObservation = Schema.decodeUnknownSync(FleetObservation, strict);

const table = (
  report: FleetReport | FleetOnboardingPlan
): readonly string[] => {
  const list = (items: readonly string[]) => items.join(", ") || "-";
  const verdict = ({
    eligible,
    reasons,
  }: FleetReport["hosts"][number]["eligibility"]["etcd"]) =>
    eligible ? "yes" : reasons.join(",");
  const lines = [
    `Fleet v${report.schemaVersion} | ${report.quorum.profile} | target: ${report.quorum.targetVotingServers} voting server(s)`,
    `Intended servers: ${list(report.quorum.intendedServerIds)}`,
    "HOST | REACHABLE | WORKER | ETCD | STORAGE | MODEL JOBS | ISOLATED WORK | PINS | BLOCKERS",
    ...report.hosts.map(({ id, intent, observed, eligibility, blockers }) =>
      [
        id,
        observed?.reachable ?? "unknown",
        verdict(eligibility.worker),
        verdict(eligibility.etcd),
        verdict(eligibility.storage),
        verdict(eligibility.modelJobs),
        verdict(eligibility.isolatedWork),
        list(intent?.pinnedExceptions ?? []),
        list(blockers),
      ].join(" | ")
    ),
  ];
  if ("onboarding" in report) {
    const plan = report.onboarding;
    lines.push(
      plan.bootstrapWarning,
      `New worker path: ${list(plan.newWorker.hostIds)}`,
      ...plan.newWorker.instructions,
      `Intended server path: ${list(plan.intendedServer.hostIds)}`,
      ...plan.intendedServer.instructions,
      `Held candidates: ${list(plan.heldCandidateIds)}`,
      `Registration-time taint (new nodes only): ${plan.registrationTaint.flag} | Candidates: ${list(plan.registrationTaint.candidateIds)}`,
      ...plan.preserve,
      "Approval checklist:",
      ...plan.approvalChecklist.map((item) => `- ${item}`),
      "Removal/rollback checklist:",
      ...plan.removalChecklist.map((item) => `- ${item}`)
    );
  }
  return lines;
};

export const runFleet = (args: readonly string[]): CliOutcome => {
  const request = parseArgs(args);
  if (!request) {
    return { exitCode: 2, stderr: [usage], stdout: [] };
  }
  const { input } = request;
  let fixture: FleetFixture;
  try {
    fixture =
      "fixture" in input
        ? decodeFixture(readJson(input.fixture))
        : {
            inventory: decodeInventory(readJson(input.inventory)),
            observed: decodeObservation(readJson(input.observed)),
          };
  } catch {
    return {
      exitCode: 1,
      stderr: [
        "Could not read or validate the supplied fleet JSON. Check the file and schema version.",
      ],
      stdout: [],
    };
  }
  const report = inspectFleet(fixture, request.settings);
  const result = request.command === "inspect" ? report : planFleet(report);
  return {
    exitCode: 0,
    stderr: [],
    stdout:
      request.format === "json"
        ? [JSON.stringify(result, null, 2)]
        : table(result),
  };
};
