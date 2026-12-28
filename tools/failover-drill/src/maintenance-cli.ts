#!/usr/bin/env node
import { accessSync, constants, readFileSync, statSync } from "node:fs";
import nodePath from "node:path";
import { parseArgs } from "node:util";

import { NodeServices } from "@effect/platform-node";
import { ProcessLive } from "@homelab/process/live";
import { Console, Effect, Layer, Result, Schema } from "effect";

import { collectKubernetesEvidence } from "./maintenance-kube.ts";
import type { Evidence } from "./maintenance-schema.ts";
import {
  EvidenceSchema,
  HostId,
  PhaseSchema,
  Timestamp,
} from "./maintenance-schema.ts";
import {
  assessMaintenance,
  defaultMaxAgeSeconds,
  formatMaintenance,
} from "./maintenance.ts";

const usage =
  "Usage: maintenance --target <node> --phase <pre-drain|post-drain|return-to-service> (--evidence <path> | --kubeconfig <path>) [--format human|json] [--max-age-seconds <n>] [--now <UTC ISO timestamp>]";
const exits = {
  "approval-required": 4,
  safe: 0,
  unknown: 5,
  unsafe: 3,
} as const;
const decodeEvidence = Schema.decodeUnknownResult(
  Schema.fromJsonString(EvidenceSchema),
  { onExcessProperty: "error" }
);
const isTarget = Schema.is(HostId);
const isPhase = Schema.is(PhaseSchema);
const isTimestamp = Schema.is(Timestamp);
const processLayer = ProcessLive.pipe(Layer.provide(NodeServices.layer));

const options = {
  evidence: { type: "string" },
  format: { default: "human", type: "string" },
  kubeconfig: { type: "string" },
  "max-age-seconds": { default: String(defaultMaxAgeSeconds), type: "string" },
  now: { type: "string" },
  phase: { type: "string" },
  target: { type: "string" },
} as const;

const readArgs = (args: readonly string[]) => {
  try {
    return parseArgs({ args: [...args], options }).values;
  } catch {
    return null;
  }
};

const callerPath = (file: string) =>
  file === "" || nodePath.isAbsolute(file)
    ? file
    : nodePath.resolve(process.env.INIT_CWD || process.cwd(), file);

const readableFile = (path: string) => {
  try {
    if (!statSync(path).isFile()) {
      return false;
    }
    accessSync(path, constants.R_OK);
    return true;
  } catch {
    return false;
  }
};

const readEvidence = (path: string): Evidence | null => {
  if (!readableFile(path)) {
    return null;
  }
  try {
    const decoded = decodeEvidence(readFileSync(path, "utf-8"));
    return Result.isSuccess(decoded) ? decoded.success : null;
  } catch {
    return null;
  }
};

const readMaxAge = (value: string) => {
  const seconds = Number(value);
  return /^\d+$/u.test(value) && Number.isSafeInteger(seconds) && seconds > 0
    ? seconds
    : null;
};

const fail = (code: number, message: string) =>
  Console.error(message).pipe(Effect.as(code));

const run = Effect.fnUntraced(function* run(args: readonly string[]) {
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    yield* Console.log(usage);
    return 0;
  }
  const values = readArgs(args);
  if (!values) {
    return yield* fail(2, usage);
  }
  const { evidence, format, kubeconfig, phase, target } = values;
  const now = values.now ?? new Date().toISOString();
  const maxAgeSeconds = readMaxAge(values["max-age-seconds"]);
  if (
    !isPhase(phase) ||
    !isTarget(target) ||
    !isTimestamp(now) ||
    (format !== "human" && format !== "json") ||
    (evidence === undefined) === (kubeconfig === undefined) ||
    maxAgeSeconds === null
  ) {
    return yield* fail(2, usage);
  }

  let snapshot: Evidence | null = null;
  let evaluatedAt = now;
  if (kubeconfig !== undefined) {
    const file = callerPath(kubeconfig);
    if (!readableFile(file)) {
      return yield* fail(
        2,
        "An explicit readable kubeconfig file is required."
      );
    }
    snapshot = yield* collectKubernetesEvidence(
      file,
      target,
      phase,
      new Date().toISOString()
    ).pipe(Effect.provide(processLayer));
    evaluatedAt = values.now ?? new Date().toISOString();
  } else if (evidence !== undefined) {
    snapshot = readEvidence(callerPath(evidence));
  }
  if (!snapshot) {
    return yield* fail(
      1,
      "Cannot read maintenance evidence or it does not match schema version 1."
    );
  }
  const report = assessMaintenance(snapshot, {
    maxAgeSeconds,
    now: evaluatedAt,
    phase,
    target,
  });
  yield* Console.log(formatMaintenance(report, format));
  return exits[report.verdict];
});

process.exitCode = await Effect.runPromise(
  run(process.argv.slice(2)).pipe(
    Effect.catchDefect(() => fail(1, "Unable to assess maintenance evidence."))
  )
);
