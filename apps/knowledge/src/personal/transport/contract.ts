import { Data, Effect, Predicate, Schema } from "effect";

export type IngestionFailure =
  | "SourceNotApproved"
  | "InvalidConfiguration"
  | "InvalidCredentials"
  | "SessionRejected"
  | "SessionExpired"
  | "MalformedResponse"
  | "TruncatedResponse"
  | "UnavailableGateway"
  | "RequestRejected"
  | "RequestTimeout"
  | "RateLimited"
  | "WrongSource"
  | "IncompleteHistory"
  | "PageLimitExceeded";

export class PersonalIngestionError extends Data.TaggedError(
  "PersonalIngestionError"
)<{ readonly reason: IngestionFailure }> {}

export const failure = (reason: IngestionFailure) =>
  new PersonalIngestionError({ reason });

const id = Schema.Trimmed.check(Schema.isMinLength(1));
const ownership = { ownerId: id, sourceId: id };
const binding = Schema.Struct({
  ...ownership,
  approvalId: id,
  approved: Schema.Literal(true),
  provenance: Schema.Literal("dedicated_personal"),
});

export type ApprovedBinding = typeof binding.Type;

const strict = { onExcessProperty: "error" } as const;
const decodeBinding = Schema.decodeUnknownEffect(binding, strict);

export const admit = (input: unknown) =>
  Effect.try({
    catch: () => failure("SourceNotApproved"),
    try: () => {
      if (
        !Predicate.isObject(input) ||
        Object.getPrototypeOf(input) !== Object.prototype ||
        !Object.keys(binding.fields).every((key) =>
          Object.hasOwn(
            Object.getOwnPropertyDescriptor(input, key) ?? {},
            "value"
          )
        )
      ) {
        return null;
      }
      return input;
    },
  }).pipe(
    Effect.flatMap(decodeBinding),
    Effect.mapError(() => failure("SourceNotApproved"))
  );

const natural = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const positive = natural.check(Schema.isGreaterThan(0));
const millis = natural.check(Schema.isLessThanOrEqualTo(2_147_483_647));
const bearerToken = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9._~-]+$/u)
);
export const decodeToken = Schema.decodeUnknownEffect(bearerToken);
const version = Schema.Literal("v2");
const status = Schema.Literal("ok");
const sessionFailure = Schema.Struct({
  status: Schema.Literals(["expired", "rejected"]),
  version,
});

const session = Schema.Struct({
  ...ownership,
  expiresAt: positive,
  headCursor: natural,
  sessionId: id,
  sessionToken: bearerToken,
  status,
  version,
});

const record = Schema.Struct({
  ...ownership,
  content: Schema.String,
  sequence: positive,
});

const page = Schema.Struct({
  ...ownership,
  hasMore: Schema.Boolean,
  items: Schema.Array(record),
  logEnvelope: Schema.Struct({
    event: Schema.Literal("page"),
    itemCount: natural,
  }),
  nextCursor: natural,
  status,
  truncated: Schema.Boolean,
  version,
});

export type RecordFrame = typeof record.Type;
export type PageFrame = typeof page.Type;

export const decodeSession = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Union([session, sessionFailure])),
  strict
);

export const decodePage = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Union([page, sessionFailure])),
  strict
);

const limits = Schema.Struct({
  maxPages: positive,
  maxRetries: natural,
  maxRetryDelayMs: millis,
  minRequestIntervalMs: millis,
  timeoutMs: millis.check(Schema.isGreaterThan(0)),
});

export type TransportLimits = typeof limits.Type;
export const decodeLimits = Schema.decodeUnknownEffect(limits, strict);

export const owns = (
  approved: ApprovedBinding,
  frame: Pick<ApprovedBinding, "ownerId" | "sourceId">
) => approved.ownerId === frame.ownerId && approved.sourceId === frame.sourceId;
