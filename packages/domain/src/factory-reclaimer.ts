import { DateTime, Option, Schema } from "effect";

import type { FactoryLabel } from "./factory-github.ts";

const ReclaimerIssueNumber = Schema.Int.check(Schema.isGreaterThan(0));

export const FactoryReclaimerCandidate = Schema.Struct({
  isPullRequest: Schema.Boolean,
  labels: Schema.Array(Schema.String),
  number: ReclaimerIssueNumber,
  title: Schema.String,
});
export type FactoryReclaimerCandidate = typeof FactoryReclaimerCandidate.Type;

export type FactoryReclaimerRead<A> =
  | { readonly _tag: "success"; readonly value: A }
  | { readonly _tag: "failure" };

export interface FactoryReclaimerObservedCandidate {
  readonly candidate: FactoryReclaimerCandidate;
  readonly comments: FactoryReclaimerRead<readonly (string | null)[]>;
  readonly openPullRequest: FactoryReclaimerRead<boolean>;
}

export interface FactoryReclaimerObservedRepository {
  /** Candidates retain the GitHub oldest-updated-first order. */
  readonly candidates: FactoryReclaimerRead<
    readonly FactoryReclaimerObservedCandidate[]
  >;
  readonly repo: string;
}

export interface FactoryReclaimerTickInput {
  /** Epoch seconds sampled once at the start of the tick. */
  readonly nowEpochSeconds: number;
  /** Repositories and candidates retain the source order used by the shell. */
  readonly repositories: readonly FactoryReclaimerObservedRepository[];
  readonly maxAttempts: number;
  readonly cooldownHours: number;
  readonly excludedLabels?: readonly string[];
}

export const FactoryReclaimerActionKind = Schema.Literals(["requeue", "stuck"]);
export type FactoryReclaimerActionKind = typeof FactoryReclaimerActionKind.Type;

export const FactoryReclaimerAction = Schema.Struct({
  issue: ReclaimerIssueNumber,
  kind: FactoryReclaimerActionKind,
  reason: Schema.String,
  repo: Schema.String,
});
export type FactoryReclaimerAction = typeof FactoryReclaimerAction.Type;

export const FactoryReclaimerSkipReason = Schema.Literals([
  "candidate-list-read-failed",
  "comments-read-failed",
  "cooling-down",
  "excluded",
  "open-pr-read-failed",
]);
export type FactoryReclaimerSkipReason = typeof FactoryReclaimerSkipReason.Type;

export const FactoryReclaimerSkip = Schema.Struct({
  ageHours: Schema.optional(Schema.Int),
  issue: Schema.NullOr(ReclaimerIssueNumber),
  reason: FactoryReclaimerSkipReason,
  repo: Schema.String,
});
export type FactoryReclaimerSkip = typeof FactoryReclaimerSkip.Type;

export const FactoryReclaimerTickPlan = Schema.Struct({
  action: Schema.NullOr(FactoryReclaimerAction),
  skipped: Schema.Array(FactoryReclaimerSkip),
});
export type FactoryReclaimerTickPlan = typeof FactoryReclaimerTickPlan.Type;

const EXCLUDED_LABELS: readonly FactoryLabel[] = [
  "factory/stuck",
  "factory/queued",
  "factory/in-progress",
  "factory/draft-pr",
];
const RUN_MARKER = /factory:run:[0-9]+:(?<timestamp>[0-9T:Z-]+)/u;

interface RunMarkerSummary {
  readonly attempts: number;
  readonly lastTimestamp: string | null;
}

const summarizeRunMarkers = (
  comments: readonly (string | null)[]
): RunMarkerSummary => {
  let attempts = 0;
  let lastTimestamp: string | null = null;
  for (const body of comments) {
    const { groups } = RUN_MARKER.exec(body ?? "") ?? {};
    if (groups?.timestamp !== undefined) {
      attempts += 1;
      lastTimestamp = groups.timestamp;
    }
  }
  return { attempts, lastTimestamp };
};

// The shell's python helper falls back to NOW for an invalid marker timestamp.
const markerEpochSeconds = (
  timestamp: string,
  nowEpochSeconds: number
): number => {
  const match =
    /^(?<year>\d{4})(?<separator>-?)(?<month>\d{2})\k<separator>(?<day>\d{2})(?<time>T.*)?$/u.exec(
      timestamp
    );
  if (!match?.groups || match.groups.year === "0000") {
    return nowEpochSeconds;
  }
  const { year, month, day, time } = match.groups;
  const date = `${year}-${month}-${day}`;
  const calendarDate = DateTime.make(date);
  if (
    Option.isNone(calendarDate) ||
    DateTime.formatIsoDateUtc(calendarDate.value) !== date ||
    (time !== undefined && Number(time.slice(1, 3)) > 23)
  ) {
    return nowEpochSeconds;
  }
  return Option.match(DateTime.make(`${date}${time ?? ""}`), {
    onNone: () => nowEpochSeconds,
    onSome: (dateTime) => Math.trunc(DateTime.toEpochMillis(dateTime) / 1000),
  });
};

const ageHours = (nowEpochSeconds: number, thenEpochSeconds: number): number =>
  Math.trunc((nowEpochSeconds - thenEpochSeconds) / 3600);

export const isFactoryReclaimerExcluded = (
  candidate: FactoryReclaimerCandidate,
  excludedLabels: readonly string[] = EXCLUDED_LABELS
): boolean =>
  candidate.isPullRequest ||
  candidate.labels.some((label) => excludedLabels.includes(label));

/** Plans at most one reclaimer action without performing any reads or writes. */
export const planFactoryReclaimerTick = (
  input: FactoryReclaimerTickInput
): FactoryReclaimerTickPlan => {
  const skipped: FactoryReclaimerSkip[] = [];

  for (const repository of input.repositories) {
    if (repository.candidates._tag === "failure") {
      skipped.push({
        issue: null,
        reason: "candidate-list-read-failed",
        repo: repository.repo,
      });
      continue;
    }

    for (const observed of repository.candidates.value) {
      const { candidate } = observed;
      if (isFactoryReclaimerExcluded(candidate, input.excludedLabels)) {
        skipped.push({
          issue: candidate.number,
          reason: "excluded",
          repo: repository.repo,
        });
        continue;
      }

      if (observed.openPullRequest._tag === "failure") {
        skipped.push({
          issue: candidate.number,
          reason: "open-pr-read-failed",
          repo: repository.repo,
        });
        continue;
      }
      if (observed.openPullRequest.value) {
        return {
          action: {
            issue: candidate.number,
            kind: "stuck",
            reason: `open PR on factory/issue-${candidate.number}/code-pr needs a human (rebase/merge/close)`,
            repo: repository.repo,
          },
          skipped,
        };
      }

      if (observed.comments._tag === "failure") {
        skipped.push({
          issue: candidate.number,
          reason: "comments-read-failed",
          repo: repository.repo,
        });
        continue;
      }

      const markers = summarizeRunMarkers(observed.comments.value);
      if (
        markers.attempts < input.maxAttempts &&
        markers.lastTimestamp !== null
      ) {
        const lastEpoch = markerEpochSeconds(
          markers.lastTimestamp,
          input.nowEpochSeconds
        );
        const age = ageHours(input.nowEpochSeconds, lastEpoch);
        if (age >= input.cooldownHours) {
          return {
            action: {
              issue: candidate.number,
              kind: "requeue",
              reason: `attempt ${markers.attempts}/${input.maxAttempts}, last run ${age}h ago`,
              repo: repository.repo,
            },
            skipped,
          };
        }
        skipped.push({
          ageHours: age,
          issue: candidate.number,
          reason: "cooling-down",
          repo: repository.repo,
        });
        continue;
      }

      return {
        action: {
          issue: candidate.number,
          kind: "stuck",
          reason: `attempts exhausted (${markers.attempts}/${input.maxAttempts}): ${candidate.title}`,
          repo: repository.repo,
        },
        skipped,
      };
    }
  }

  return { action: null, skipped };
};
