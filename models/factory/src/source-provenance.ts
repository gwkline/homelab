// oxlint-disable max-classes-per-file -- Source provenance contract and its typed admission error belong together.
import { Effect, Schema } from "effect";

import { EpochMs, NonEmpty } from "./specs.ts";

const DOMAIN_LIKE_SOURCE_ID =
  /(?:^|[_:])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}\.?(?=$|[_:])/u;
const HEX_MAIL_ID = /^[a-f0-9]{16,}$/u;
const JWT_LIKE_SOURCE_ID = /^[a-z0-9_-]+\.[a-z0-9_-]+\.[a-z0-9_-]*$/u;

// Opaque, non-identifying source namespace (never an email address, domain, or OAuth identity).
export const SourceIdSchema = NonEmpty.check(
  Schema.makeFilter(
    (value) =>
      /^[a-z0-9][a-z0-9._:-]{1,63}$/u.test(value) &&
      !DOMAIN_LIKE_SOURCE_ID.test(value) &&
      !HEX_MAIL_ID.test(value) &&
      !JWT_LIKE_SOURCE_ID.test(value) &&
      !value.startsWith("ya29."),
    {
      description:
        "Opaque lowercase source identifier (2-64 chars, no email addresses, domains, or raw identities)",
    }
  )
);
export type SourceId = typeof SourceIdSchema.Type;

export const SourceScopeSchema = Schema.Literals([
  "dedicated-personal",
  "shared-account",
  "mixed-corpus",
  "unknown",
]);
export type SourceScope = typeof SourceScopeSchema.Type;

export const SourceCorpusKindSchema = Schema.Literals([
  "dedicated-personal-log",
  "historical-mixed-corpus",
  "shared-mailbox",
  "unknown",
]);
export type SourceCorpusKind = typeof SourceCorpusKindSchema.Type;

export const SourceIsolationStatusSchema = Schema.Literals([
  "verified-isolated",
  "unverified",
  "post-retrieval-only",
]);
export type SourceIsolationStatus = typeof SourceIsolationStatusSchema.Type;

export const SourceProvenanceSchema = Schema.Struct({
  corpusKind: SourceCorpusKindSchema,
  establishedAt: EpochMs,
  establishedBy: NonEmpty,
  isolationStatus: SourceIsolationStatusSchema,
  scope: SourceScopeSchema,
  sourceId: SourceIdSchema,
});
export type SourceProvenance = typeof SourceProvenanceSchema.Type;

export interface AdmittedPersonalSource {
  readonly corpusKind: "dedicated-personal-log";
  readonly establishedAt: number;
  readonly establishedBy: string;
  readonly isolationStatus: "verified-isolated";
  readonly scope: "dedicated-personal";
  readonly sourceId: SourceId;
}

// oxlint-disable-next-line unicorn/throw-new-error -- TaggedError is a class factory, not a constructor.
export class SourceProvenanceError extends Schema.TaggedError<SourceProvenanceError>()(
  "SourceProvenanceError",
  {
    code: Schema.Literals([
      "missing-provenance",
      "invalid-source-id",
      "ambiguous-scope",
      "shared-account-forbidden",
      "mixed-corpus-forbidden",
      "post-retrieval-only-forbidden",
      "unverified-isolation",
    ]),
    message: Schema.String,
  }
) {}

// Deny-by-default source-provenance admission gate (#993).
// Must run BEFORE any enumeration, Gmail fetch, log import, or aggregate storage.
export const admitDedicatedPersonalSource = (
  provenance: SourceProvenance | null | undefined
): Effect.Effect<AdmittedPersonalSource, SourceProvenanceError> => {
  if (provenance === null || provenance === undefined) {
    return Effect.fail(
      new SourceProvenanceError({
        code: "missing-provenance",
        message:
          "Refusing reconciliation: explicit dedicated-personal source provenance is required before enumeration, fetch, or log import",
      })
    );
  }

  if (!Schema.is(SourceIdSchema)(provenance.sourceId)) {
    return Effect.fail(
      new SourceProvenanceError({
        code: "invalid-source-id",
        message:
          "Refusing reconciliation: sourceId must be an opaque non-identifying slug (no email addresses, domains, or raw identities)",
      })
    );
  }

  if (
    provenance.scope === "shared-account" ||
    provenance.corpusKind === "shared-mailbox"
  ) {
    return Effect.fail(
      new SourceProvenanceError({
        code: "shared-account-forbidden",
        message:
          "Refusing reconciliation: shared accounts/mailboxes are not admitted as dedicated personal sources",
      })
    );
  }

  if (
    provenance.scope === "mixed-corpus" ||
    provenance.corpusKind === "historical-mixed-corpus"
  ) {
    return Effect.fail(
      new SourceProvenanceError({
        code: "mixed-corpus-forbidden",
        message:
          "Refusing reconciliation: historical mixed-scope corpora are not admitted as dedicated personal sources",
      })
    );
  }

  if (provenance.isolationStatus === "post-retrieval-only") {
    return Effect.fail(
      new SourceProvenanceError({
        code: "post-retrieval-only-forbidden",
        message:
          "Refusing reconciliation: post-retrieval filtering does not satisfy pre-fetch personal source isolation",
      })
    );
  }

  if (provenance.isolationStatus !== "verified-isolated") {
    return Effect.fail(
      new SourceProvenanceError({
        code: "unverified-isolation",
        message:
          "Refusing reconciliation: source isolationStatus must be verified-isolated before fetch or import",
      })
    );
  }

  if (
    provenance.scope !== "dedicated-personal" ||
    provenance.corpusKind !== "dedicated-personal-log"
  ) {
    return Effect.fail(
      new SourceProvenanceError({
        code: "ambiguous-scope",
        message:
          "Refusing reconciliation: ambiguous or unknown source scope/corpusKind is denied by default",
      })
    );
  }

  const { establishedBy, establishedAt } = provenance;
  const attestation =
    typeof establishedBy === "string" ? establishedBy.trim().toLowerCase() : "";
  if (
    attestation === "" ||
    attestation === "unset" ||
    !Number.isSafeInteger(establishedAt) ||
    establishedAt <= 0
  ) {
    return Effect.fail(
      new SourceProvenanceError({
        code: "unverified-isolation",
        message:
          "Refusing reconciliation: explicit operator attestation (establishedBy and positive establishedAt) is required",
      })
    );
  }

  return Effect.succeed({
    corpusKind: "dedicated-personal-log",
    establishedAt,
    establishedBy,
    isolationStatus: "verified-isolated",
    scope: "dedicated-personal",
    sourceId: provenance.sourceId,
  });
};
