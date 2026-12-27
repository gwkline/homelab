import { DateTime, Option, Schema } from "effect";

export const PersonalItemKind = Schema.Literals([
  "decision",
  "commitment",
  "deadline",
  "delegated",
]);
export type PersonalItemKind = typeof PersonalItemKind.Type;

export const PersonalItemStatus = Schema.Literals(["open", "waiting", "done"]);
export type PersonalItemStatus = typeof PersonalItemStatus.Type;

export const PersonalSourceScope = Schema.Literal("manual");
export type PersonalSourceScope = typeof PersonalSourceScope.Type;

export const PersonalStorageLifetime = Schema.Literals([
  "ephemeral-memory",
  "isolated-file",
]);
export type PersonalStorageLifetime = typeof PersonalStorageLifetime.Type;

export const PersonalDeskState = Schema.Literals([
  "ready",
  "blank",
  "stale",
  "invalid",
  "unavailable",
]);
export type PersonalDeskState = typeof PersonalDeskState.Type;

const titleLength = [Schema.isMinLength(1), Schema.isMaxLength(160)] as const;
const Title = Schema.Trimmed.check(...titleLength);
const TitleInput = Schema.Trim.check(...titleLength);
const DueDate = Schema.NullOr(
  Schema.String.check(
    Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u),
    Schema.makeFilter((value) =>
      Option.exists(
        DateTime.make(value),
        (date) => DateTime.formatIsoDateUtc(date) === value
      )
    )
  )
);
const Note = Schema.NullOr(Schema.String.check(Schema.isMaxLength(1000)));
const Counterparty = Schema.NullOr(
  Schema.String.check(Schema.isMaxLength(120))
);
const Timestamp = Schema.String.check(
  Schema.makeFilter((value) =>
    Option.exists(
      DateTime.make(value),
      (date) => DateTime.formatIso(date) === value
    )
  )
);
const ReviewedAt = Schema.NullOr(Timestamp);

export const PersonalItem = Schema.Struct({
  counterparty: Counterparty,
  createdAt: Timestamp,
  dueDate: DueDate,
  id: Schema.String,
  kind: PersonalItemKind,
  note: Note,
  reviewedAt: ReviewedAt,
  sourceScope: PersonalSourceScope,
  status: PersonalItemStatus,
  title: Title,
  updatedAt: Timestamp,
});
export type PersonalItem = typeof PersonalItem.Type;

export const CreatePersonalItemRequest = Schema.Struct({
  counterparty: Schema.optionalKey(Counterparty),
  dueDate: Schema.optionalKey(DueDate),
  kind: PersonalItemKind,
  note: Schema.optionalKey(Note),
  sourceScope: PersonalSourceScope,
  status: Schema.optionalKey(PersonalItemStatus),
  title: TitleInput,
});
export type CreatePersonalItemRequest = typeof CreatePersonalItemRequest.Type;

export const UpdatePersonalItemRequest = Schema.Struct({
  counterparty: Schema.optionalKey(Counterparty),
  dueDate: Schema.optionalKey(DueDate),
  note: Schema.optionalKey(Note),
  reviewedAt: Schema.optionalKey(ReviewedAt),
  status: Schema.optionalKey(PersonalItemStatus),
  title: Schema.optionalKey(TitleInput),
});
export type UpdatePersonalItemRequest = typeof UpdatePersonalItemRequest.Type;

export const PersonalDeskResponse = Schema.Struct({
  asOf: Schema.String,
  items: Schema.Array(PersonalItem),
  lastUpdatedAt: Schema.NullOr(Schema.String),
  lifetime: PersonalStorageLifetime,
  lifetimeNotice: Schema.String,
  reason: Schema.optionalKey(Schema.String),
  staleAfterHours: Schema.Finite,
  state: PersonalDeskState,
});
export type PersonalDeskResponse = typeof PersonalDeskResponse.Type;

export const personalApi = {
  desk: "/api/personal/desk",
  item: "/api/personal/items/:id",
  items: "/api/personal/items",
} as const;
