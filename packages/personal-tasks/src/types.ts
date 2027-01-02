import { Effect, Schema } from "effect";

import { ScopeDeniedError } from "./errors.ts";

const NonBlank = Schema.String.check(
  Schema.makeFilter((text) => text.trim() !== "")
);
const Timestamp = Schema.String.check(
  Schema.makeFilter((text) => Number.isFinite(new Date(text).valueOf()))
);
export const Amount = Schema.Natural.check(
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER)
);

export const TaskState = Schema.Literals([
  "pending",
  "running",
  "blocked",
  "verified",
]);
export type TaskState = typeof TaskState.Type;

export const SourceProvenance = Schema.Struct({
  kind: Schema.Literals(["manual", "approved-personal-source"]),
  sourceId: NonBlank,
});
export type SourceProvenance = typeof SourceProvenance.Type;

export const EvidenceRef = Schema.Struct({
  digest: NonBlank,
  id: NonBlank,
  kind: NonBlank,
  recordedAt: Timestamp,
  uri: NonBlank,
});
export type EvidenceRef = typeof EvidenceRef.Type;

export const CommitmentProposal = Schema.Struct({
  confirmedAt: Schema.NullOr(Timestamp),
  confirmedByOwner: Schema.Boolean,
  id: NonBlank,
  proposedAt: Timestamp,
  summary: NonBlank,
});
export type CommitmentProposal = typeof CommitmentProposal.Type;

export const ClaimLease = Schema.Struct({
  claimToken: NonBlank,
  claimantId: NonBlank,
  claimedAt: Timestamp,
  leaseExpiresAt: Timestamp,
  stepId: Schema.NullOr(NonBlank),
});
export type ClaimLease = typeof ClaimLease.Type;

export const StepAttempt = Schema.Struct({
  attempt: Schema.Natural,
  costMicroUsd: Schema.NullOr(Amount),
  errorReason: Schema.NullOr(NonBlank),
  evidenceRef: Schema.NullOr(EvidenceRef),
  finishedAt: Schema.NullOr(Timestamp),
  idempotencyKey: NonBlank,
  modelReservationMicroUsd: Schema.NullOr(Amount),
  retrySafe: Schema.Boolean,
  startedAt: Timestamp,
  status: Schema.Literals(["running", "succeeded", "failed", "ambiguous"]),
  stepId: NonBlank,
});
export type StepAttempt = typeof StepAttempt.Type;

export const EscalationRequest = Schema.Struct({
  evidenceRefs: Schema.Array(EvidenceRef),
  owner: NonBlank,
  reason: NonBlank,
  requestedAt: Timestamp,
  taskId: NonBlank,
});
export type EscalationRequest = typeof EscalationRequest.Type;

export const PersonalTask = Schema.Struct({
  activeClaim: Schema.NullOr(ClaimLease),
  blockedReason: Schema.NullOr(NonBlank),
  createdAt: Timestamp,
  deadline: Schema.NullOr(Timestamp),
  escalation: Schema.NullOr(EscalationRequest),
  evidenceRefs: Schema.Array(EvidenceRef),
  id: NonBlank,
  idempotencyKey: NonBlank,
  maxStepRetries: Schema.Natural,
  owner: NonBlank,
  proposedCommitments: Schema.Array(CommitmentProposal),
  revision: Schema.Natural,
  sourceProvenance: SourceProvenance,
  state: TaskState,
  stepAttempts: Schema.Array(StepAttempt),
  title: NonBlank,
  updatedAt: Timestamp,
});
export type PersonalTask = typeof PersonalTask.Type;

export interface PersonalSourceApproval {
  readonly owner: string;
  readonly sourceId: string;
}

export const assertPersonalScope = (
  owner: unknown,
  provenance: unknown,
  approvals: readonly PersonalSourceApproval[] = []
): Effect.Effect<SourceProvenance, ScopeDeniedError> =>
  Schema.decodeUnknownEffect(SourceProvenance)(provenance, {
    onExcessProperty: "error",
  }).pipe(
    Effect.mapError(() => new ScopeDeniedError()),
    Effect.filterOrFail(
      (source) =>
        typeof owner === "string" &&
        owner.trim() !== "" &&
        (source.kind === "manual" ||
          approvals.some(
            (approval) =>
              approval.owner === owner && approval.sourceId === source.sourceId
          )),
      () => new ScopeDeniedError()
    )
  );
