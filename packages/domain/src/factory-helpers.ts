import { Option, Schema } from "effect";

import type {
  FactoryCheckVerdict,
  FactoryMarkerStatus,
  FactoryWorkflow,
} from "./factory-github.ts";

export const FactoryRunMarkerPrefix = "factory:run:";

export interface FactoryMarkerBodyInput {
  readonly extraMarkdown?: string;
  readonly issue: number | string;
  readonly requestedBy?: string;
  readonly startedAt: string;
  readonly status: FactoryMarkerStatus;
  readonly updatedAt?: string;
  readonly workerModel?: string;
  readonly workflow: FactoryWorkflow;
}

/** Reproduces marker.sh's body, including its raw interpolation and final LF. */
export const factoryMarkerBody = (input: FactoryMarkerBodyInput): string => {
  const rows = [
    input.updatedAt ? `| Updated | ${input.updatedAt} |\n` : "",
    input.requestedBy ? `| Requested by | ${input.requestedBy} |\n` : "",
    input.workerModel ? `| Model | ${input.workerModel} |\n` : "",
  ].join("");

  return [
    `<!-- ${FactoryRunMarkerPrefix}${input.issue}:${input.startedAt} -->`,
    "## 🏭 Factory Run",
    "",
    "| | |",
    "|---|---|",
    `| Status | ${input.status} |`,
    `| Started | ${input.startedAt} |`,
    `${rows}| Profile | ${input.workflow.profile} |`,
    `| Workflow | ${input.workflow.profile}@${input.workflow.version} (${input.workflow.image}) |`,
    "",
    input.extraMarkdown || "_Worker dispatched._",
    "",
  ].join("\n");
};

const JsonValue = Schema.fromJsonString(Schema.Unknown);
const decodeJson = Schema.decodeUnknownOption(JsonValue);
const RED = new Set([
  "failure",
  "timed_out",
  "action_required",
  "stale",
  "cancelled",
]);
const PENDING = new Set([
  "",
  "pending",
  "queued",
  "in_progress",
  "waiting",
  "requested",
]);
const GREEN = new Set(["success", "skipped", "neutral"]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// jq's // operator treats only null and false as absent; notably, "" wins.
const jqOr = (value: unknown, fallback: unknown): unknown =>
  value === null || value === false || value === undefined ? fallback : value;

const classifyValues = (values: readonly unknown[]): FactoryCheckVerdict => {
  if (values.some((value) => typeof value === "string" && RED.has(value))) {
    return "red";
  }
  if (
    values.length === 0 ||
    values.some((value) => typeof value === "string" && PENDING.has(value))
  ) {
    return "pending";
  }
  if (
    values.every((value) => typeof value === "string" && GREEN.has(value)) &&
    values.some((value) => value === "success")
  ) {
    return "green";
  }
  return "unknown";
};

/** Classifies the JSON accepted by the shell jq helper; malformed data is pending. */
export const classifyChecksJson = (json: string): FactoryCheckVerdict =>
  Option.match(decodeJson(json), {
    onNone: () => "pending",
    onSome: (root) => {
      if (!isRecord(root)) {
        return "pending";
      }
      const runs = jqOr(root.check_runs, []);
      if (runs === null || runs === false) {
        return "pending";
      }

      let rows: readonly unknown[];
      if (Array.isArray(runs)) {
        rows = runs;
      } else if (isRecord(runs)) {
        rows = Object.values(runs);
      } else {
        return "pending";
      }

      const values: unknown[] = [];
      for (const row of rows) {
        if (row === null) {
          values.push("");
        } else if (isRecord(row)) {
          values.push(jqOr(jqOr(row.conclusion, row.status), ""));
        } else {
          // jq's .conclusion access fails on scalar array entries.
          return "pending";
        }
      }
      return classifyValues(values);
    },
  });

const PROTECTED_PATH_PREFIXES = [
  ".github/",
  "apps/factory/reviewer/",
  "apps/factory/collector/",
  "apps/factory/lib/",
  "packages/domain/",
  "packages/process/",
] as const;

const PROTECTED_FILES = new Set([
  "apps/hermes/package.json",
  "package.json",
  "package-lock.json",
  "renovate.json",
]);

/** Returns grep's protected input lines in order, retaining duplicates and LF endings. */
export const factoryProtectedPaths = (input?: string): string => {
  const matches = (input ?? "")
    .split("\n")
    .filter(
      (path) =>
        PROTECTED_FILES.has(path) ||
        PROTECTED_PATH_PREFIXES.some((prefix) => path.startsWith(prefix))
    );
  return matches.length === 0 ? "" : `${matches.join("\n")}\n`;
};

/** Returns verify_for's command as inert shell text, including echo's LF. */
export const verifyFor = (repo?: string): string => {
  if (repo?.includes("launchpad")) {
    return "cargo check --workspace --all-targets\n";
  }
  if (repo?.includes("homelab")) {
    return 'for f in $(git diff --name-only HEAD -- \'*.sh\'); do shellcheck -s sh "$f" 2>/dev/null || dash -n "$f" || exit 1; done; echo verify-ok\n';
  }
  return "\n";
};

/** Mirrors factory_medic_marker; None represents either required arg being absent or empty. */
export const factoryMedicMarker = (
  headSha?: string,
  state?: string
): Option.Option<string> =>
  headSha && state
    ? Option.some(`factory:medic:${headSha}:${state}`)
    : Option.none();
