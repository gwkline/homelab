import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
} from "node:fs";
import path from "node:path";

import { Schema } from "effect";
import { parse as parseYaml } from "yaml";

import type { CliOutcome } from "./errors.ts";
import { evaluateQuorumGate } from "./quorum-gate-policy.ts";
import type { QuorumGateReport } from "./quorum-gate-policy.ts";
import {
  QuorumGateFixture,
  QuorumGateInventory,
  QuorumGateObservation,
  ServerTransitionEvidence,
} from "./quorum-gate-schema.ts";
import { K3S_VERSION } from "./versions.ts";

const usage =
  "usage: quorum-gate preflight|postflight (--fixture PATH | --inventory PATH --observed PATH --evidence PATH) [--node-config PATH] [--format table|json] [--now ISO] [--max-age-hours N]";
const options = new Set([
  "--fixture",
  "--inventory",
  "--observed",
  "--evidence",
  "--node-config",
  "--format",
  "--now",
  "--max-age-hours",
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
  const evidence = values.get("--evidence");
  if (fixture && !inventory && !observed && !evidence) {
    return { fixture };
  }
  if (!fixture && inventory && observed && evidence) {
    return { evidence, inventory, observed };
  }
};

const parseArgs = (args: readonly string[]) => {
  const [command, ...flags] = args;
  const values = parseFlags(flags);
  if ((command !== "preflight" && command !== "postflight") || !values) {
    return;
  }
  const input = parseInput(values);
  const format = values.get("--format") ?? "table";
  const evaluatedAt = values.get("--now") ?? new Date().toISOString();
  const maxAgeHours = Number(values.get("--max-age-hours") ?? "24");
  if (
    !input ||
    (format !== "table" && format !== "json") ||
    Number.isNaN(Date.parse(evaluatedAt)) ||
    !Number.isFinite(maxAgeHours) ||
    maxAgeHours <= 0
  ) {
    return;
  }
  return {
    command,
    evaluatedAt,
    format,
    input,
    maxAgeHours,
    nodeConfig: values.get("--node-config"),
  } as const;
};

const readText = (file: string): string => {
  // Do not block opening a FIFO before the regular-file check.
  // eslint-disable-next-line no-bitwise
  const handle = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    if (!fstatSync(handle).isFile()) {
      throw new Error("not a regular file");
    }
    return readFileSync(handle, "utf-8");
  } finally {
    closeSync(handle);
  }
};

const readJson = (file: string): unknown => JSON.parse(readText(file));

const strict = { onExcessProperty: "error" } as const;
const decodeFixture = Schema.decodeUnknownSync(QuorumGateFixture);
const decodeInventory = Schema.decodeUnknownSync(QuorumGateInventory);
const decodeObservation = Schema.decodeUnknownSync(QuorumGateObservation);
const decodeEvidence = Schema.decodeUnknownSync(
  ServerTransitionEvidence,
  strict
);
const RawFixture = Schema.Struct({
  evidence: Schema.Unknown,
  inventory: Schema.Unknown,
  observed: Schema.Unknown,
});
const decodeRawFixture = Schema.decodeUnknownSync(RawFixture, strict);
const decodeNodeConfig = Schema.decodeUnknownSync(
  Schema.Struct({
    data: Schema.Struct({
      "api-vip": Schema.String,
      "cni-ip": Schema.String,
      ip: Schema.String,
      "server-2": Schema.String,
      "server-3": Schema.String,
    }),
  })
);
const decodeServerConfig = Schema.decodeUnknownSync(
  Schema.Struct({ disable: Schema.Array(Schema.String) })
);

const readFixture = (
  input: NonNullable<ReturnType<typeof parseInput>>
): QuorumGateFixture => {
  if ("fixture" in input) {
    const raw = decodeRawFixture(readJson(input.fixture));
    decodeEvidence(raw.evidence);
    return decodeFixture(raw);
  }
  return {
    evidence: decodeEvidence(readJson(input.evidence)),
    inventory: decodeInventory(readJson(input.inventory)),
    observed: decodeObservation(readJson(input.observed)),
  };
};

const table = (report: QuorumGateReport): readonly string[] => {
  const reason = ({ code, hostId, message }: QuorumGateReport["reasons"][0]) =>
    `- ${code}${hostId === null ? "" : ` [${hostId}]`}: ${message}`;
  const bullets = (items: readonly string[]) =>
    items.map((item) => `- ${item}`);
  return [
    `Phase: ${report.phase} | ${report.status} | path: ${report.path}`,
    `Voting members: ${report.votingMembers.join(", ") || "-"}`,
    "Reasons:",
    ...(report.reasons.length > 0 ? report.reasons.map(reason) : ["- none"]),
    ...(report.warnings.length > 0
      ? ["Warnings:", ...report.warnings.map(reason)]
      : []),
    `Next safe human step: ${report.nextStep}`,
    "Forbidden actions:",
    ...bullets(report.forbiddenActions),
    "Operator checks:",
    ...bullets(report.operatorChecks),
    `Rollback: ${report.rollback}`,
  ];
};

// Exit 0 when the gate passes, 3 when it blocks, so a script cannot mistake a
// readable report for permission to continue.
export const runQuorumGate = (
  args: readonly string[],
  repoRoot: string
): CliOutcome => {
  const request = parseArgs(args);
  if (!request) {
    return { exitCode: 2, stderr: [usage], stdout: [] };
  }
  let report: QuorumGateReport;
  try {
    const node = decodeNodeConfig(
      parseYaml(
        readText(
          request.nodeConfig ??
            path.join(repoRoot, "clusters/home/node/node.yaml")
        )
      )
    );
    const server = decodeServerConfig(
      parseYaml(
        readText(path.join(repoRoot, "bootstrap/k3s-server-config.yaml"))
      )
    );
    report = evaluateQuorumGate(readFixture(request.input), {
      command: request.command,
      evaluatedAt: request.evaluatedAt,
      expectedDisabled: server.disable,
      expectedK3sVersion: K3S_VERSION,
      maxAgeHours: request.maxAgeHours,
      nodeAddresses: node.data,
    });
  } catch {
    return {
      exitCode: 1,
      stderr: [
        "Could not read or validate the supplied gate inputs. Check the files and schema version.",
      ],
      stdout: [],
    };
  }
  const passed =
    request.command === "preflight"
      ? report.status === "ready"
      : report.phase === "ha-verified";
  return {
    exitCode: passed ? 0 : 3,
    stderr: [],
    stdout:
      request.format === "json"
        ? [JSON.stringify(report, null, 2)]
        : table(report),
  };
};
